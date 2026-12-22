const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { PlayerManager } = require("../ziplayer/dist/index.js");

const track = (n) => ({
	id: String(n),
	title: `T${n}`,
	url: `https://example.com/t/${n}`,
	duration: 300_000,
	source: "mock",
	requestedBy: "u",
});

function mockPlugin(calls) {
	return {
		name: "mock",
		version: "1.0.0",
		priority: 10,
		canHandle: () => true,
		search: async (query) => {
			const n = (String(query).match(/\d+/) || ["1"])[0];
			return { tracks: [{ ...track(n), isLive: /live/.test(query) }], query, source: "mock" };
		},
		getStream: async (t) => ({
			stream: new Readable({ read() {} }),
			streamType: "ogg/opus",
			track: t,
			recreate: async (position) => (calls.recreate.push(position), new Readable({ read() {} })),
		}),
		getRelatedTracks: async () => [],
	};
}

async function withPlayer(fn, managerOptions = {}) {
	const calls = { recreate: [] };
	const manager = new PlayerManager({ plugins: [mockPlugin(calls)], extractorTimeout: 5000, ...managerOptions });
	const player = await manager.create("g1");
	try {
		await fn({ manager, player, calls });
	} finally {
		await player.destroy();
		manager.destroy?.();
	}
}

test("playNext() without arguments still advances to the next queued track (and is false on an empty queue)", async () => {
	await withPlayer(async ({ player }) => {
		await player.play("mock 1", "u");
		await player.play("mock 2", "u");
		await player.play("mock 3", "u");
		assert.equal(player.queue.currentTrack.title, "T1");
		assert.equal(await player.playNext(), true);
		assert.equal(player.queue.currentTrack.title, "T2");
		assert.equal(await player.playNext(), true);
		assert.equal(player.queue.currentTrack.title, "T3");
		assert.equal(await player.playNext(), false, "queue is empty");
	});
});

test("playNext(query) searches and puts the track at the front without restarting playback", async () => {
	await withPlayer(async ({ player }) => {
		await player.play("mock 1", "u");
		await player.play("mock 2", "u");
		const result = await player.playNext("mock 9", "u"); // with a query the result describes what was enqueued
		assert.equal(result.track.title, "T9");
		assert.equal(result.requestedBy, "u");
		assert.equal(player.queue.currentTrack.title, "T1", "current track keeps playing");
		assert.deepEqual(
			player.queue.tracks.map((t) => t.title),
			["T9", "T2"],
		);
	});
});

test("player.filter has queue-like methods and runs the filter.apply flow", async () => {
	await withPlayer(async ({ player, calls }) => {
		assert.equal(player.filter.isEmpty, true);
		assert.ok(player.filter.available().includes("bassboost"));

		// not playing: the set changes, nothing to rebuild
		await player.filter.add("bassboost");
		assert.equal(player.filter.has("bassboost"), true);
		assert.equal(player.filter.size, 1);
		assert.match(player.filter.string, /bass/);
		assert.deepEqual(calls.recreate, []);

		await player.play("mock 1", "u");
		const filtersAtStart = calls.recreate.length;

		// playing: a changed set rebuilds the stream at the current position
		await player.filter.add("nightcore");
		assert.equal(calls.recreate.length, filtersAtStart + 1);
		// unchanged set / apply:false: no rebuild
		await player.filter.add("nightcore");
		await player.filter.remove("bassboost", { apply: false });
		assert.equal(calls.recreate.length, filtersAtStart + 1);
		assert.equal(player.filter.has("bassboost"), false);

		await player.filter.toggle("nightcore"); // -> removed, rebuild
		assert.equal(player.filter.isEmpty, true);
		assert.equal(calls.recreate.length, filtersAtStart + 2);
		await player.filter.set(["bassboost", "nightcore"]);
		assert.deepEqual(player.filter.active.map((f) => f.name).sort(), ["bassboost", "nightcore"]);
		await player.filter.clear();
		assert.equal(player.filter.size, 0);
		assert.equal(calls.recreate.length, filtersAtStart + 4);
		assert.equal((await player.filter.clear()).length, 0);
		assert.equal(calls.recreate.length, filtersAtStart + 4, "clearing an empty set is a no-op");
	});
});

test("player.seek runs the seek flow: recreate at the position, time continues from there, bad input is refused", async () => {
	await withPlayer(async ({ player, calls }) => {
		assert.equal(await player.seek(5000), false, "nothing is playing");
		await player.play("mock 1", "u");
		assert.equal(await player.seek(5000), true);
		assert.equal(calls.recreate.at(-1), 5000);
		assert.ok(player.getTime().current >= 5000, `time restarted at ${player.getTime().current}`);
		assert.equal(await player.seek(Number.NaN), false);
		assert.equal(await player.seek(-100), true);
		assert.equal(calls.recreate.at(-1), 0, "negative positions are clamped to 0");
		assert.equal(await player.seek(999_999), true);
		assert.equal(calls.recreate.at(-1), 300_000, "positions beyond track.duration are clamped to track.duration");
	});
});

test("seek and filter.apply bridge internal events to public seek and filtersApplied events", async () => {
	await withPlayer(async ({ manager, player }) => {
		const playerEvents = [];
		const managerEvents = [];
		player.on("seek", (payload) => playerEvents.push(["seek", payload]));
		player.on("filtersApplied", (payload) => playerEvents.push(["filtersApplied", payload]));
		manager.on("seek", (_p, payload) => managerEvents.push(["seek", payload]));
		manager.on("filtersApplied", (_p, payload) => managerEvents.push(["filtersApplied", payload]));

		await player.play("mock 1", "u");
		await player.seek(12_000);
		await player.filter.add("bassboost");

		assert.equal(playerEvents[0][0], "seek");
		assert.equal(playerEvents[0][1].track.title, "T1");
		assert.equal(playerEvents[0][1].position, 12_000);
		assert.equal(playerEvents[1][0], "filtersApplied");
		assert.deepEqual(
			playerEvents[1][1].filters.map((f) => f.name),
			["bassboost"],
		);
		assert.equal(typeof playerEvents[1][1].position, "number");
		assert.deepEqual(managerEvents, playerEvents);
	});
});

test("seek and filter are refused / skipped for live tracks", async () => {
	await withPlayer(async ({ player, calls }) => {
		await player.play("mock 7 live", "u");
		assert.equal(player.queue.currentTrack.isLive, true);
		assert.equal(await player.seek(5000), false);
		const before = calls.recreate.length;
		await player.filter.add("bassboost");
		assert.equal(calls.recreate.length, before, "a live stream cannot be rebuilt at a position");
	});
});

test("player.filter.add while playing runs stream.filter in stream.reposition (live PlayerHandle.hasFilters)", async () => {
	const debug = [];
	await withPlayer(
		async ({ manager, player }) => {
			manager.on("debug", (msg) => debug.push(String(msg)));

			await player.play("mock 1", "u");
			assert.equal(
				debug.some((m) => m.includes("stream.filter spawning ffmpeg")),
				false,
				"no filter on initial play",
			);

			await player.filter.add("bassboost");
			assert.equal(
				debug.some((m) => m.includes("stream.filter spawning ffmpeg")),
				true,
				`stream.filter must run after filter.add while playing; debug: ${debug.slice(-15).join(" | ")}`,
			);

			const beforeClear = debug.length;
			await player.filter.clear();
			assert.equal(
				debug.slice(beforeClear).some((m) => m.includes("SKIP stream.reposition step=stream.filter")),
				true,
				"stream.filter is skipped after clearing filters",
			);
		},
		{ debug: true, debugLevel: "debug" },
	);
});

test("deprecated getters write to the manager's debug channel instead of console.warn", async () => {
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	try {
		await withPlayer(
			async ({ manager, player }) => {
				const debug = [];
				manager.on("debug", (message) => debug.push(String(message)));
				void player.destroyed;
				assert.ok(
					debug.some((m) => /Deprecated: Player\.destroyed/.test(m)),
					`debug: ${debug.join(" | ")}`,
				);
				void player.filters;
				assert.ok(
					debug.some((m) => /Deprecated: Player\.filters/.test(m)),
					`debug: ${debug.join(" | ")}`,
				);
			},
			{ debug: true, debugLevel: "warn" },
		);
	} finally {
		console.warn = originalWarn;
	}
	assert.deepEqual(warnings, [], "console.warn must not be used");
});
