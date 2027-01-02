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
	const player = await manager.create("managed-guild", {
		preload: { enabled: false },
		crossfade: { enabled: false },
		tts: { mode: "pause" },
		...options,
	});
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

test("previous() on one guild does not cancel another guild's previous()", async () => {
	const { manager } = await managed(async (track) => {
		if (track.id === "g1-a") await sleep(80);
		return audioStream();
	});
	try {
		const p1 = await manager.create("g1", { crossfade: { enabled: false }, tts: { mode: "pause" } });
		const p2 = await manager.create("g2", { crossfade: { enabled: false }, tts: { mode: "pause" } });
		await p1.play({ id: "g1-a", title: "G1 A", url: "https://ex/g1-a" });
		await p1.play({ id: "g1-b", title: "G1 B", url: "https://ex/g1-b" });
		await p1.skip();
		await p2.play({ id: "g2-a", title: "G2 A", url: "https://ex/g2-a" });
		await p2.play({ id: "g2-b", title: "G2 B", url: "https://ex/g2-b" });
		await p2.skip();

		const [prev1, prev2] = await Promise.all([p1.previous(), p2.previous()]);
		assert.equal(prev1?.id, "g1-a");
		assert.equal(prev2?.id, "g2-a");
	} finally {
		await manager.destroy();
	}
});

test("Player calls record source='Player' in bus trace", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		await player.play("a");
		await player.pause();
		const pauseTrace = manager.bus.recent({ kind: "exec", name: "play.pause", playerId: player.id }).at(-1);
		assert.ok(pauseTrace);
		assert.equal(pauseTrace.source, "Player");
	} finally {
		await manager.destroy();
	}
});

test("destroy() during pending search aborts play() without recreating queue or starting playback", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		let releaseSearch;
		let started = 0;
		player.on("trackStart", () => started++);
		manager.bus.reg(
			"search.resolve",
			() =>
				new Promise((resolve) => {
					releaseSearch = resolve;
				}),
			{ stage: "before" },
		);

		const p = player.play("slow-song");
		await sleep(15);
		await player.destroy();
		await assert.rejects(p, (e) => e.code === "ABORTED");
		releaseSearch?.();
		await sleep(20);

		assert.equal(started, 0);
		assert.equal(manager.controllers.queue.get("managed-guild"), undefined);
		assert.equal(manager.controllers.audio.get("managed-guild"), undefined);
	} finally {
		await manager.destroy();
	}
});

test("stop() during pending search aborts play() and prevents playback", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		let releaseSearch;
		let started = 0;
		player.on("trackStart", () => started++);
		manager.bus.reg(
			"search.resolve",
			() =>
				new Promise((resolve) => {
					releaseSearch = resolve;
				}),
			{ stage: "before" },
		);

		const p = player.play("slow-song");
		await sleep(15);
		await player.stop();
		assert.equal((await p).track, null);
		releaseSearch?.();
		await sleep(20);

		assert.equal(started, 0);
		assert.equal(player.queue.currentTrack, null);
		assert.equal(player.queue.size, 0);
	} finally {
		await manager.destroy();
	}
});

test("anti-stuck hitting controlledSkipThreshold stops cleanly and emits playerStop and queueEnd", async () => {
	const { manager, player } = await managed(async () => ({ stream: new Readable({ read() {} }), type: "ogg/opus" }), {
		antiStuck: { stuckTimeoutMs: 40, maxRetries: 1, retryDelayMs: 10, controlledSkipThreshold: 1 },
	});
	try {
		const events = [];
		player.on("playerStop", () => events.push("playerStop"));
		player.on("queueEnd", () => events.push("queueEnd"));
		await player.play("stuck-track");
		await sleep(500);

		assert.equal(player.queue.currentTrack, null);
		assert.ok(events.includes("playerStop"), "playerStop should emit when anti-stuck gives up");
		assert.ok(events.includes("queueEnd"), "queueEnd should emit when anti-stuck gives up");
	} finally {
		await manager.destroy();
	}
});

test("changePlayerId() keeps player-scoped bus listeners working under the new ID", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		const seen = [];
		manager.bus.on("custom.test", (p, meta) => seen.push({ p, id: meta.playerId }), { playerId: player.id });
		player.changePlayerId("renamed-guild");
		manager.bus.emit("managed-guild", "custom.test", "old");
		manager.bus.emit("renamed-guild", "custom.test", "new");
		assert.deepEqual(seen, [{ p: "new", id: "renamed-guild" }]);
	} finally {
		await manager.destroy();
	}
});

test("conn.connect uses per-player queue lane so concurrent connects serialize", () => {
	const { FlowRegistry, registerDefaultFlows } = require("../ziplayer/dist/flows/index.js");
	const { Bus } = require("../ziplayer/dist/bus/index.js");
	const bus = new Bus();
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const inspected = bus.inspect("conn.connect");
	assert.deepEqual(inspected.defaults.lane, { key: "conn", policy: "queue" });
	bus.dispose();
});

test("tts.play times out if stuck in autopaused and tts.stop emits tts.ended only once", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		let endedCount = 0;
		player.on("ttsEnd", () => endedCount++);

		// 1. Stuck in AutoPaused (no voice subscriber) -> times out cleanly and next TTS runs
		const ok1 = await manager.bus.value(
			"tts.play",
			{ playerId: player.id, stream: audioStream(), startTimeoutMs: 40 },
			{ playerId: player.id },
		);
		assert.equal(ok1, true);

		// 2. tts.stop while playing emits tts.ended / ttsEnd only once
		endedCount = 0;
		const p2 = manager.bus.value(
			"tts.play",
			{ playerId: player.id, stream: audioStream(), startTimeoutMs: 500 },
			{ playerId: player.id },
		);
		await sleep(15);
		await manager.bus.exec("tts.stop", { playerId: player.id }, { playerId: player.id });
		await p2;
		assert.equal(endedCount, 1);
	} finally {
		await manager.destroy();
	}
});

test("skip during crossfade stream loading does not drop the next track", async () => {
	let releaseB;
	const { manager, player } = await managed(async (t) => {
		if (t.id === "B") {
			await new Promise((r) => {
				releaseB = r;
			});
		}
		return audioStream();
	});
	try {
		// Enable crossfade on audio slot
		const audioSlot = manager.controllers.audio.ensure(player.id);
		audioSlot.mixer = { add: () => "s1", crossfadeTo: () => "s2", remove: () => {} };
		await player.play({ id: "A", title: "A", url: "https://ex/A" });
		await player.play({ id: "B", title: "B", url: "https://ex/B" });
		await player.play({ id: "C", title: "C", url: "https://ex/C" });

		// Start crossfade.next while B's stream is still pending
		const cf = manager.bus.exec(
			"crossfade.next",
			{ playerId: player.id, player: player.handle(), track: player.queue.currentTrack, sessionId: audioSlot.sessionId },
			{ playerId: player.id },
		);
		await sleep(15);
		// Skip before B finishes loading -> should play B (not C!) and keep C in queue
		const skipPromise = player.skip();
		await sleep(15);
		releaseB?.();
		const skippedTo = await skipPromise;
		await cf;
		assert.equal(skippedTo?.id, "B");
		assert.equal(player.queue.currentTrack?.id, "B");
		assert.deepEqual(
			player.queue.tracks.map((t) => t.id),
			["C"],
		);
	} finally {
		await manager.destroy();
	}
});

test("follower channel switch keeps subscribing to leader, and real disconnect ends forward mode", async () => {
	const { manager } = await managed(async () => audioStream());
	try {
		const leader = await manager.create("leader-g");
		const follower = await manager.create("follower-g");

		const subs1 = [];
		const subs2 = [];
		const conn1 = { state: { status: "ready" }, subscribe: (p) => (subs1.push(p), { unsubscribe() {} }), destroy() {} };
		const conn2 = { state: { status: "ready" }, subscribe: (p) => (subs2.push(p), { unsubscribe() {} }), destroy() {} };

		const fSlot = manager.controllers.connections.attach(follower.id);
		fSlot.discord = conn1;

		assert.equal(await follower.subscribeTo(leader), true);
		const leaderPlayer = manager.controllers.audio.getAudioPlayer(leader.id);
		assert.equal(subs1[0], leaderPlayer);

		// Simulate follower reconnecting / switching channel (replacing: true)
		await manager.bus.exec("conn.create", { playerId: follower.id, connection: conn2 }, { playerId: follower.id });
		await manager.bus.exec("conn.subscribe", { playerId: follower.id, connection: conn2 }, { playerId: follower.id });
		assert.equal(manager.controllers.forward.isForwarding(follower.id), true);
		assert.equal(subs2[0], leaderPlayer, "new connection must subscribe to leader, not follower");

		// Simulate real disconnect (replacing not set) -> emits forwardModeEnd and unblocks follower
		const ended = [];
		follower.on("forwardModeEnd", (_l, reason) => ended.push(reason));
		await manager.bus.exec("conn.destroy", { playerId: follower.id, kind: "discord" }, { playerId: follower.id });
		assert.equal(manager.controllers.forward.isForwarding(follower.id), false);
		assert.deepEqual(ended, ["disconnected"]);
	} finally {
		await manager.destroy();
	}
});

test("stop() does not abort search() or custom commands calling ctx.exec('play.stop')", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		await player.play("a");
		let releaseSearch;
		manager.bus.reg(
			"search.resolve",
			() =>
				new Promise((resolve) => {
					releaseSearch = resolve;
				}),
			{ stage: "before" },
		);
		const searchPromise = player.search("slow-query");
		await sleep(15);
		let customFinished = false;
		manager.bus.reg("custom.cmd", async (ctx) => {
			await ctx.exec("play.stop", { playerId: player.id });
			customFinished = true;
			return "done";
		});
		const customResult = await manager.bus.value("custom.cmd", null, { playerId: player.id });
		assert.equal(customFinished, true);
		assert.equal(customResult, "done");
		assert.equal(player.queue.currentTrack, null);
		releaseSearch?.();
		const res = await searchPromise;
		assert.equal(res.tracks.length, 1);
	} finally {
		await manager.destroy();
	}
});

test("play() -> changePlayerId() -> destroy() still aborts in-flight play()", async () => {
	const { manager, player } = await managed(async () => audioStream());
	try {
		let releaseSearch;
		manager.bus.reg(
			"search.resolve",
			() =>
				new Promise((resolve) => {
					releaseSearch = resolve;
				}),
			{ stage: "before" },
		);
		const p = player.play("slow-song");
		await sleep(15);
		player.changePlayerId("renamed-before-destroy");
		await player.destroy();
		await assert.rejects(p, (e) => e.code === "ABORTED");
		releaseSearch?.();
		await sleep(20);
		assert.equal(manager.controllers.queue.get("renamed-before-destroy"), undefined);
	} finally {
		await manager.destroy();
	}
});

test("crossfade discards stale stream and reloads when queue changes during stream.get", async () => {
	let releaseB;
	let destroyedB = false;
	const fetched = [];
	const { manager, player } = await managed(async (t) => {
		fetched.push(t.id);
		if (t.id === "B") {
			await new Promise((r) => {
				releaseB = r;
			});
			const s = audioStream();
			s.destroy = () => {
				destroyedB = true;
			};
			return s;
		}
		return audioStream();
	});
	try {
		await player.play({ id: "A", title: "A", url: "https://ex/A" });
		await player.play({ id: "B", title: "B", url: "https://ex/B" });
		const audioSlot = manager.controllers.audio.ensure(player.id);
		audioSlot.mixer = { add: () => "s1", crossfadeTo: () => "s2", remove: () => {} };
		const cf = manager.bus.exec(
			"crossfade.next",
			{ playerId: player.id, player: player.handle(), track: player.queue.currentTrack, sessionId: audioSlot.sessionId },
			{ playerId: player.id },
		);
		await sleep(15);
		await player.insert({ id: "X", title: "X", url: "https://ex/X" }, 0);
		releaseB?.();
		await cf;
		assert.equal(destroyedB, true, "stale B stream must be destroyed");
		assert.equal(player.queue.currentTrack?.id, "X");
		assert.ok(fetched.includes("X"), "X stream must be fetched");
	} finally {
		await manager.destroy();
	}
});

test("after stage observer on a flow step does not overwrite step out value", async () => {
	const { FlowRegistry, flow } = require("../ziplayer/dist/flows/index.js");
	const { Bus } = require("../ziplayer/dist/bus/index.js");
	const bus = new Bus();
	const flows = new FlowRegistry(bus);
	const log = [];
	bus.reg("pick", () => ({ id: "track-1" }));
	bus.reg("pick", () => log.push("seen"), { stage: "after" });
	flows.define(flow("test.after").exec("pick", { out: "track" }).build());
	const state = await flows.run("test.after", { playerId: "p1" }, { playerId: "p1" });
	assert.deepEqual(state.track, { id: "track-1" });
	assert.deepEqual(log, ["seen"]);
	bus.dispose();
});
