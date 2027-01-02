const test = require("node:test");
const assert = require("node:assert/strict");

const { PlayerManager } = require("../ziplayer/dist");

test("Player setVolume constraints and event", async (t) => {
	const mgr = new PlayerManager();
	t.after(() => mgr.destroy());

	const player = await mgr.create("g1");

	// out of range
	assert.equal(player.setVolume(-10), false);
	assert.equal(player.setVolume(201), false);

	let evtOld = null,
		evtNew = null;
	player.on("volumeChange", (oldV, newV) => {
		evtOld = oldV;
		evtNew = newV;
	});

	const ok = player.setVolume(50);
	assert.equal(ok, true);
	assert.equal(player.volume, 50);
	assert.equal(evtOld, 100);
	assert.equal(evtNew, 50);
});

test("PlayerManager stats snapshot aggregates from runtime controllers", async (t) => {
	const mgr = new PlayerManager();
	t.after(() => mgr.destroy());

	await mgr.create("g1");

	const stats = mgr.getStats();
	assert.equal(typeof stats.players, "number");
	assert.equal(stats.players, 1);
	assert.equal(typeof stats.playback, "object");
	assert.equal(typeof stats.playback.playing, "number");
	assert.equal(typeof stats.playback.paused, "number");
	assert.equal(typeof stats.playback.idle, "number");
	assert.equal(typeof stats.streams, "object");
	assert.equal(typeof stats.streams.active, "number");
	assert.equal(typeof stats.streams.loading, "number");
	assert.equal(typeof stats.queues, "object");
	assert.equal(typeof stats.queues.totalTracks, "number");
	assert.equal(typeof stats.preload, "object");
	assert.equal(typeof stats.preload.active, "number");
	assert.equal(typeof stats.transitions, "object");
	assert.equal(typeof stats.transitions.active, "number");
	assert.equal(stats.totalPlayers, 1);
	assert.equal(stats.totalTracksInQueue, stats.queues.totalTracks);
});

const path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable } = require("node:stream");
const { BasePlugin } = require("../ziplayer/dist/plugins/BasePlugin");

const pTrack = (n, title = `T${n}`) => ({
	id: String(n),
	title,
	url: `https://example.com/t/${n}`,
	duration: 300_000,
	source: "mock",
	requestedBy: "u",
});

function mockPlayerPlugin(calls = { recreate: [] }) {
	return {
		name: "mock",
		version: "1.0.0",
		priority: 10,
		canHandle: () => true,
		search: async (query) => {
			const n = (String(query).match(/\d+/) || ["1"])[0];
			return { tracks: [{ ...pTrack(n), isLive: /live/.test(query) }], query, source: "mock" };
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
	const manager = new PlayerManager({ plugins: [mockPlayerPlugin(calls)], extractorTimeout: 5000, ...managerOptions });
	const player = await manager.create("g1", { crossfade: { enabled: false }, tts: { mode: "pause" } });
	try {
		await fn({ manager, player, calls });
	} finally {
		await player.destroy();
		manager.destroy?.();
	}
}

test("M4: PlayerManager + Player thin facade play -> skip -> previous -> pause/resume -> destroy", async () => {
	const manager = new PlayerManager({ plugins: [mockPlayerPlugin()], extractorTimeout: 5000 });
	const seenEvents = [];
	manager.on("trackStart", (_p, track) => seenEvents.push(`trackStart:${track.id}`));
	manager.on("playerPause", () => seenEvents.push("playerPause"));
	manager.on("playerResume", () => seenEvents.push("playerResume"));
	manager.on("playerDestroy", () => seenEvents.push("playerDestroy"));

	const player = await manager.create("guild-cutover", { crossfade: { enabled: false }, tts: { mode: "pause" } });
	try {
		const ok = await player.play("mock 1", "user-1");
		assert.ok(ok);
		assert.equal(player.queue.currentTrack.title, "T1");
		assert.ok(seenEvents.includes("trackStart:1"));

		await player.pause();
		assert.equal(player.isPaused, true);
		assert.ok(seenEvents.includes("playerPause"));

		await player.resume();
		assert.equal(player.isPaused, false);
		assert.ok(seenEvents.includes("playerResume"));

		await player.queue.add(pTrack("2", "Second Track"));
		const next = await player.skip();
		assert.equal(next.id, "2");
		assert.equal(player.queue.currentTrack.id, "2");

		const prev = await player.previous();
		assert.equal(prev.id, "1");
		assert.equal(player.queue.currentTrack.id, "1");

		await player.setVolume(75);
		assert.equal(player.volume, 75);

		await player.destroy();
		assert.equal(player.isDestroyed, true);
		assert.ok(seenEvents.includes("playerDestroy"));
		assert.equal(manager.has("guild-cutover"), false);
	} finally {
		await manager.dispose();
	}
});

test("M4: PlayerManager flows patch option customizes flow at creation", async () => {
	let patchedCalled = false;
	const manager = new PlayerManager({
		plugins: [mockPlayerPlugin()],
		flows: {
			"play.start": (f) => {
				f.insertBefore("track.load", {
					kind: "code",
					id: "custom.hook",
					opts: {
						run: () => {
							patchedCalled = true;
						},
					},
				});
			},
		},
	});

	const player = await manager.create("guild-patch");
	try {
		await player.play("mock 1", "user-1");
		assert.equal(patchedCalled, true);
	} finally {
		await manager.dispose();
	}
});

test("playNext() without arguments advances to the next queued track and returns track: null on empty queue", async () => {
	await withPlayer(async ({ player }) => {
		await player.play("mock 1", "u");
		await player.play("mock 2", "u");
		await player.play("mock 3", "u");
		assert.equal(player.queue.currentTrack.title, "T1");
		const r1 = await player.playNext();
		assert.equal(r1.track?.title, "T2");
		assert.equal(player.queue.currentTrack.title, "T2");
		const r2 = await player.playNext();
		assert.equal(r2.track?.title, "T3");
		assert.equal(player.queue.currentTrack.title, "T3");
		const r3 = await player.playNext();
		assert.equal(r3.track, null, "queue is empty");
		assert.deepEqual(r3.tracks, []);
	});
});

test("playNext(query) searches and puts the track at the front without restarting playback", async () => {
	await withPlayer(async ({ player }) => {
		await player.play("mock 1", "u");
		await player.play("mock 2", "u");
		const result = await player.playNext("mock 9", "u");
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

		await player.filter.add("bassboost");
		assert.equal(player.filter.has("bassboost"), true);
		assert.equal(player.filter.size, 1);
		assert.match(player.filter.string, /bass/);
		assert.deepEqual(calls.recreate, []);

		await player.play("mock 1", "u");
		const filtersAtStart = calls.recreate.length;

		await player.filter.add("nightcore");
		assert.equal(calls.recreate.length, filtersAtStart + 1);
		await player.filter.add("nightcore");
		await player.filter.remove("bassboost", { apply: false });
		assert.equal(calls.recreate.length, filtersAtStart + 1);
		assert.equal(player.filter.has("bassboost"), false);

		await player.filter.toggle("nightcore");
		assert.equal(player.filter.isEmpty, true);
		assert.equal(calls.recreate.length, filtersAtStart + 2);
		await player.filter.set(["bassboost", "nightcore"]);
		assert.deepEqual(player.filter.active.map((f) => f.name).sort(), ["bassboost", "nightcore"]);
		await player.filter.clear();
		assert.equal(player.filter.size, 0);
		assert.equal(calls.recreate.length, filtersAtStart + 4);
		assert.equal((await player.filter.clear()).length, 0);
		assert.equal(calls.recreate.length, filtersAtStart + 4);
	});
});

test("player.seek runs the seek flow: recreate at the position, time continues from there, bad input is refused", async () => {
	await withPlayer(async ({ player, calls }) => {
		assert.equal(await player.seek(5000), false, "nothing is playing");
		await player.play("mock 1", "u");
		assert.equal(await player.seek(5000), true);
		assert.equal(calls.recreate.at(-1), 5000);
		assert.ok(player.getTime().current >= 5000);
		assert.equal(await player.seek(Number.NaN), false);
		assert.equal(await player.seek(-100), true);
		assert.equal(calls.recreate.at(-1), 0);
		assert.equal(await player.seek(999_999), true);
		assert.equal(calls.recreate.at(-1), 300_000);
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
		assert.equal(calls.recreate.length, before);
	});
});

test("debugLevel accepts boolean true and false", async () => {
	await withPlayer(
		async ({ manager }) => {
			assert.equal(manager.debugEnabled, true);
		},
		{ debugLevel: true },
	);
	await withPlayer(
		async ({ manager }) => {
			assert.equal(manager.debugEnabled, false);
		},
		{ debugLevel: false },
	);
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
			);

			await player.filter.add("bassboost");
			assert.equal(
				debug.some((m) => m.includes("stream.filter spawning ffmpeg")),
				true,
			);

			const beforeClear = debug.length;
			await player.filter.clear();
			assert.equal(
				debug.slice(beforeClear).some((m) => m.includes("SKIP stream.reposition step=stream.filter")),
				true,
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
				assert.ok(debug.some((m) => /Deprecated: Player\.destroyed/.test(m)));
				void player.filters;
				assert.ok(debug.some((m) => /Deprecated: Player\.filters/.test(m)));
			},
			{ debug: true, debugLevel: "warn" },
		);
	} finally {
		console.warn = originalWarn;
	}
	assert.deepEqual(warnings, []);
});

test("Player and Track preserve requestedBy user objects while search plugins receive the ID", async (t) => {
	class RequesterPlugin extends BasePlugin {
		constructor() {
			super();
			this.name = "requester";
			this.version = "1.0.0";
			this.searchedBy = [];
		}
		async search(query, requestedBy) {
			this.searchedBy.push(requestedBy);
			return {
				tracks: [
					{
						id: "requested-track",
						title: query,
						url: "https://example.com/requested-track",
						duration: 1,
						requestedBy,
						source: this.name,
					},
				],
			};
		}
		async getStream() {
			return { stream: Readable.from([Buffer.from("audio")]), type: "arbitrary" };
		}
	}

	const plugin = new RequesterPlugin();
	const manager = new PlayerManager({ plugins: [plugin], autoCleanup: false });
	t.after(() => manager.destroy());

	const player = await manager.create("requested-by-object");
	const firstUser = { id: "661968947327008768", username: "__ziji" };
	const firstResult = await player.search("object request", firstUser);
	assert.equal(plugin.searchedBy[0], firstUser.id);
	assert.strictEqual(firstResult.tracks[0].requestedBy, firstUser);

	const secondUser = { id: "second-user", username: "second" };
	const cachedResult = await player.search("object request", { requestedBy: secondUser });
	assert.equal(plugin.searchedBy.length, 1);
	assert.strictEqual(cachedResult.tracks[0].requestedBy, secondUser);
	assert.strictEqual(firstResult.tracks[0].requestedBy, firstUser);

	const playbackUser = { id: "playback-user", username: "playback" };
	const playResult = await player.play(firstResult.tracks[0], playbackUser);
	assert.ok(playResult);
	assert.strictEqual(playResult.track.requestedBy, playbackUser);
});

test("a PlayerManager created and never destroyed does not keep the process alive", async () => {
	const childScript = `
const { PlayerManager } = require(${JSON.stringify(path.join(__dirname, "..", "ziplayer", "dist"))});
new PlayerManager({ autoCleanup: true });
console.log("created");
`;
	const child = spawn(process.execPath, ["-e", childScript], { stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	const exitedOnItsOwn = await new Promise((resolve) => {
		const timer = setTimeout(() => {
			child.kill();
			resolve(false);
		}, 3000);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
	assert.ok(stdout.includes("created"));
	assert.equal(exitedOnItsOwn, true);
});

test("deprecated player.queue methods and getters work and emit deprecation warnings", async () => {
	await withPlayer(
		async ({ manager, player }) => {
			const debug = [];
			manager.on("debug", (message) => debug.push(String(message)));

			const t1 = pTrack("1", "Track 1");
			const t2 = pTrack("2", "Track 2");
			const t3 = pTrack("3", "Track 3");
			const t4 = pTrack("4", "Track 4");

			assert.equal(player.queue.addMultiple([t1, t2]), 2);
			assert.equal(player.queue.insertMultiple([t3, t4], 1), 4);
			assert.deepEqual(
				player.queue.tracksList.map((t) => t.id),
				["1", "3", "4", "2"],
			);
			assert.equal(player.queue.lastTrack?.id, "2");
			assert.equal(player.queue.getTrack(1)?.id, "3");
			assert.equal(player.queue.indexOf("4"), 2);
			assert.equal(player.queue.has(t4), true);
			assert.equal(player.queue.findTracks((t) => t.id === "3").length, 1);
			assert.equal(player.queue.snapshot().length, 4);
			assert.equal(player.queue.getTracks().length, 4);

			assert.equal(player.queue.move(0, 2), true);
			assert.equal(player.queue.swap(0, 1), true);
			assert.deepEqual(
				player.queue.tracks.map((t) => t.id),
				["4", "3", "1", "2"],
			);

			assert.equal(player.queue.removeMultiple([1, 3]).length, 2);
			assert.deepEqual(
				player.queue.tracks.map((t) => t.id),
				["4", "1"],
			);

			assert.equal(player.queue.removeWhere((t) => t.id === "4").length, 1);
			assert.deepEqual(
				player.queue.tracks.map((t) => t.id),
				["1"],
			);

			player.queue.setCurrent(t2);
			assert.equal(player.queue.currentTrack?.id, "2");
			assert.equal(player.queue.nextTrack?.id, "1");

			assert.equal(player.queue.setLoop(1), "track");
			assert.equal(player.queue.isLooping(), true);
			assert.equal(player.queue.getLoopMode(), "track");
			assert.equal(player.queue.nextTrack?.id, "2");
			assert.equal(player.queue.loop(), "track");
			assert.equal(player.queue.loop("off"), "off");

			assert.equal(player.queue.next()?.id, "1");
			assert.equal(player.queue.previousTracksCount, 1);
			assert.equal(player.queue.history.length, 1);
			assert.equal(player.queue.previous()?.id, "2");
			assert.equal(player.queue.next()?.id, "1");
			assert.equal(player.queue.jumpToHistory(1)?.id, "2");

			player.queue.restoreNext(t2, t1);
			assert.equal(player.queue.setAutoPlay(true), true);
			player.queue.setWillNext(t3);
			assert.equal(player.queue.willNextTrack()?.id, "3");
			player.queue.clearWillNext();
			assert.equal(player.queue.willNext, null);

			player.queue.setRelated([t4]);
			assert.equal(player.queue.related.length, 1);
			assert.equal(player.queue.relatedTracksState().length, 1);

			const json = player.queue.toJSON();
			player.queue.clearHistory();
			assert.equal(player.queue.previousTracksCount, 0);
			player.queue.reset();
			assert.equal(player.queue.size, 0);
			assert.equal(player.queue.currentTrack, null);
			player.queue.fromJSON(json);
			assert.equal(player.queue.currentTrack?.id, "2");

			assert.ok(debug.some((m) => /Deprecated: player\.queue\.addMultiple\(\)/.test(m)));
		},
		{ debug: true, debugLevel: "warn" },
	);
});

test("deprecated player.filter methods work and emit deprecation warnings", async () => {
	await withPlayer(
		async ({ manager, player }) => {
			const debug = [];
			manager.on("debug", (message) => debug.push(String(message)));

			assert.ok(player.filter.getAvailableFilters().some((f) => f.name === "bassboost"));
			assert.ok(player.filter.getFiltersByCategory("eq").some((f) => f.name === "bassboost"));

			await player.filter.add("bassboost", { apply: false });
			assert.equal(player.filter.hasFilter("bassboost"), true);
			assert.equal(player.filter.getActiveFilters().length, 1);
			assert.match(player.filter.getFilterString(), /bass/);

			assert.equal(await player.filter.removeFilter("nonexistent"), false);
			assert.equal(await player.filter.removeFilter("bassboost"), true);
			assert.equal(player.filter.hasFilter("bassboost"), false);

			await player.filter.add("nightcore", { apply: false });
			assert.equal(await player.filter.clearFilters(), true);
			assert.equal(player.filter.isEmpty, true);

			await player.filter.add("nightcore", { apply: false });
			assert.equal(await player.filter.clearAll(), true);
			assert.equal(player.filter.isEmpty, true);

			assert.ok(debug.some((m) => /Deprecated: player\.filter\.getAvailableFilters\(\)/.test(m)));
			assert.ok(debug.some((m) => /Deprecated: player\.filter\.getFiltersByCategory\(\)/.test(m)));
			assert.ok(debug.some((m) => /Deprecated: player\.filter\.removeFilter\(\)/.test(m)));
			assert.ok(debug.some((m) => /Deprecated: player\.filter\.clearAll\(\)/.test(m)));
		},
		{ debug: true, debugLevel: "warn" },
	);
});

test("getManager and getPlayer share singleton across separate ziplayer module loads via globalThis", async (t) => {
	const distEntry = require.resolve("../ziplayer/dist");
	const copyA = require(distEntry);
	delete require.cache[distEntry];
	const copyB = require(distEntry);

	assert.notEqual(copyA, copyB);

	const mgr = new copyA.PlayerManager();
	t.after(async () => {
		await mgr.destroy();
		delete globalThis[Symbol.for("ziplayer.globalManager")];
	});

	const player = await mgr.create("shared-guild");
	assert.equal(copyA.getManager(), mgr);
	assert.equal(copyB.getManager(), mgr);
	assert.equal(copyB.getPlayer("shared-guild"), player);

	await mgr.destroy();
	assert.equal(copyA.getManager(), null);
	assert.equal(copyB.getManager(), null);
});
