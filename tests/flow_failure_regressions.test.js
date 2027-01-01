const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { Bus } = require("../ziplayer/dist/bus/index.js");
const { FlowRegistry, registerDefaultFlows } = require("../ziplayer/dist/flows/index.js");
const { createControllers } = require("../ziplayer/dist/controllers/index.js");
const { normalizeStreamInfo, PlayerManager } = require("../ziplayer/dist");

const track = (id) => ({ id, title: id, url: `https://example.invalid/${id}`, duration: 120_000, source: "mock" });
const tick = () => new Promise((resolve) => setTimeout(resolve, 200));

async function setup(search = async () => ({ tracks: [track("1")] })) {
	const bus = new Bus({ defaultTimeoutMs: 3000 });
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const controllers = createControllers(bus);
	const failing = new Set();
	controllers.plugins.addPlugin({
		name: "mock",
		version: "1",
		priority: 1,
		canHandle: () => true,
		search,
		getStream: async (t) => {
			if (failing.has(t.id)) throw new Error("boom");
			const stream = new Readable({ read() {} });
			stream.push(Buffer.alloc(4000));
			return { stream, type: "ogg/opus" };
		},
	});
	const events = [];
	bus.on("*", (_payload, meta) => events.push(meta.type));
	const playerId = "g";
	controllers.audio.ensure(playerId, { volume: 80 });
	const player = { id: playerId, options: { extractorTimeout: 2000 }, hasFilters: false };
	const close = () => {
		controllers.detachPlayer(playerId);
		controllers.dispose();
		bus.dispose();
	};
	return { bus, flows, controllers, failing, events, playerId, player, close };
}

async function playTwo(t) {
	await t.flows.run("play.request", { playerId: t.playerId, player: t.player, query: "x" });
	await t.bus.exec("queue.add", { playerId: t.playerId, track: track("2"), alreadyPlaying: true });
}

const seek = (t) => t.flows.run("seek", { playerId: t.playerId, player: t.player, position: 5000 }, { playerId: t.playerId });

test("a seek that cannot get a stream keeps the current audio, and its end still advances the queue", async () => {
	const t = await setup();
	try {
		await playTwo(t);
		const slot = t.controllers.audio.get(t.playerId);
		t.failing.add("1");
		await assert.rejects(seek(t), /No stream available/);
		await tick();
		assert.notEqual(slot.audioPlayer.state.status, "idle");
		assert.equal(slot.suppressEnd, false);
		assert.equal(t.controllers.queue.get(t.playerId).currentTrack.id, "1");

		slot.audioPlayer.stop(true); // natural end
		await tick();
		assert.equal(t.controllers.queue.get(t.playerId).currentTrack.id, "2");
	} finally {
		t.close();
	}
});

test("a reposition that fails after the audio stopped advances the queue", async () => {
	const t = await setup();
	try {
		await playTwo(t);
		t.failing.add("1");
		let stopped = false;
		t.bus.reg(
			"stream.get",
			() => {
				if (!stopped) stopped = t.controllers.audio.get(t.playerId).audioPlayer.stop(true);
			},
			{ stage: "before" },
		);
		const slot = t.controllers.audio.get(t.playerId);
		await assert.rejects(seek(t));
		await tick();
		assert.equal(t.controllers.queue.get(t.playerId).currentTrack.id, "2");
		assert.equal(slot.suppressEnd, false);
	} finally {
		t.close();
	}
});

test("play.next with no search result does not queue or start anything", async () => {
	const t = await setup(async () => ({ tracks: [] }));
	try {
		await t.flows.run("play.next", { playerId: t.playerId, player: t.player, query: "none" });
		assert.ok(!t.events.includes("queued"));
		assert.ok(!t.events.includes("flow.error"));
	} finally {
		t.close();
	}
});

test("normalizeStreamInfo is exported from the package root", () => {
	assert.equal(typeof normalizeStreamInfo, "function");
});

const quick = (t, extra = {}) => (t.player.options.antiStuck = { maxRetries: 1, retryDelayMs: 10, ...extra });
const request = (t, query) => t.flows.run("play.request", { playerId: t.playerId, player: t.player, query });
const current = (t) => t.controllers.queue.get(t.playerId).currentTrack?.id ?? null;
const byQuery = async (query) => ({ tracks: [track(query)] });

test("a first track that cannot start emits track.error and does not block the next request", async () => {
	const t = await setup(byQuery);
	try {
		quick(t);
		t.failing.add("bad");
		await request(t, "bad");
		assert.ok(t.events.includes("track.error"));
		assert.equal(current(t), null);
		await request(t, "good");
		assert.equal(current(t), "good");
		assert.notEqual(t.controllers.audio.get("g").audioPlayer.state.status, "idle");
	} finally {
		t.close();
	}
});

test("antiStuck retries recover a track without reporting an error", async () => {
	const t = await setup(byQuery);
	try {
		quick(t);
		t.failing.add("flaky");
		t.bus.reg("stream.get", () => void setTimeout(() => t.failing.delete("flaky")), { stage: "before" });
		await request(t, "flaky");
		assert.equal(current(t), "flaky");
		assert.ok(!t.events.includes("track.error"));
	} finally {
		t.close();
	}
});

for (const [action, bad, expected] of [
	["skip", "2", "3"],
	["previous", "1", "2"],
]) {
	test(`${action} onto a failing track moves on to the next one`, async () => {
		const t = await setup();
		try {
			quick(t);
			await playTwo(t);
			await t.bus.exec("queue.add", { playerId: "g", track: track("3"), alreadyPlaying: true });
			if (action === "previous") await t.bus.exec("skip", { playerId: "g", player: t.player });
			t.failing.add(bad);
			await t.bus.exec(action, { playerId: "g", player: t.player });
			assert.equal(current(t), expected);
		} finally {
			t.close();
		}
	});
}

test("controlledSkipThreshold stops after that many failures in a row", async () => {
	const t = await setup();
	try {
		quick(t, { controlledSkipThreshold: 1 });
		await playTwo(t);
		await t.bus.exec("queue.add", { playerId: "g", track: track("3"), alreadyPlaying: true });
		t.failing.add("2");
		await t.bus.exec("skip", { playerId: "g", player: t.player });
		assert.equal(current(t), null);
		assert.equal(t.controllers.queue.get("g").size, 1);
	} finally {
		t.close();
	}
});

test("continuing playback with play() throws when the track cannot start", async () => {
	const manager = new PlayerManager({
		plugins: [
			{
				name: "mock",
				version: "1",
				priority: 1,
				canHandle: () => true,
				search: byQuery,
				getStream: async () => {
					throw new Error("boom");
				},
			},
		],
	});
	try {
		const player = await manager.create("continue-guild", { antiStuck: { maxRetries: 0 } });
		await manager.bus.exec("queue.add", { playerId: player.id, track: track("1"), alreadyPlaying: true });
		await assert.rejects(player.play(null));
	} finally {
		await manager.destroy();
	}
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const audioStream = () => {
	const stream = new Readable({ read() {} });
	stream.push(Buffer.alloc(4000));
	return { stream, type: "ogg/opus" };
};

async function managed(getStream, options = {}) {
	const manager = new PlayerManager({
		plugins: [{ name: "mock", version: "1", priority: 1, canHandle: () => true, search: byQuery, getStream }],
	});
	const player = await manager.create("managed-guild", { preload: { enabled: false }, ...options });
	return { manager, player };
}

test("two concurrent play() calls on an idle player start only one track and queue the other", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		const started = [];
		player.on("trackStart", (t) => started.push(t.id));
		manager.bus.reg("search.resolve", () => sleep(30), { stage: "before" });
		await Promise.all([player.play("a"), player.play("b")]);
		assert.deepEqual(started, [player.queue.currentTrack.id]);
		assert.equal(player.queue.size, 1);
		assert.notEqual(player.queue.tracks[0].id, player.queue.currentTrack.id);
	} finally {
		await manager.destroy();
	}
});

for (const next of [["b"], []]) {
	test(`a permanently stalled track is given up after maxRetries (${next.length} queued)`, async () => {
		const calls = {};
		const { manager, player } = await managed(
			async (t) => {
				calls[t.id] = (calls[t.id] ?? 0) + 1;
				return t.id === "a" ? { stream: new Readable({ read() {} }), type: "ogg/opus" } : audioStream();
			},
			{ antiStuck: { stuckTimeoutMs: 50, maxRetries: 2 } },
		);
		try {
			const errors = [];
			player.on("playerError", (_err, t) => errors.push(t.id));
			await player.play("a");
			for (const id of next) await player.play(id);
			await sleep(800);
			assert.equal(calls.a, 3, "the first start plus two recoveries");
			assert.deepEqual(errors, ["a"]);
			assert.equal(player.queue.currentTrack?.id ?? null, next[0] ?? null);
		} finally {
			await manager.destroy();
		}
	});
}

test("a follower cannot drive playback or the queue", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		await player.play("a");
		await player.play("b");
		manager.controllers.forward.isForwarding = () => true;
		assert.equal(await player.pause(), false);
		assert.equal(await player.resume(), false);
		assert.equal(await player.stop(), false);
		assert.equal(await player.skip(), null);
		assert.equal(await player.previous(), null);
		assert.equal(await player.seek(1000), false);
		assert.equal(player.setVolume(10), false);
		assert.equal(await player.insert("c"), 1);
		await player.clearQueue();
		assert.equal((await player.play()).track, null);
		assert.equal((await player.playNext()).track, null);
		await assert.rejects(player.play("c"), /forward mode/);
		assert.equal(player.isPaused, false);
		assert.equal(player.queue.currentTrack.id, "a");
		assert.equal(player.queue.size, 1);
	} finally {
		await manager.destroy();
	}
});
