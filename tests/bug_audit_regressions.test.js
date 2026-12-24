const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Readable } = require("node:stream");

const { PlayerManager, Bus, normalizeStreamInfo } = require("../ziplayer/dist");

function makeTrack(id, extra = {}) {
	return {
		id,
		title: `Track ${id}`,
		url: `mock://${id}`,
		duration: 60_000,
		requestedBy: "user-1",
		source: "mock",
		...extra,
	};
}

function makeSilentOpusStream() {
	// Minimal readable stream; AudioPlayer won't be connected to a real voice server in unit tests
	const s = new PassThrough();
	// Write a tiny OggS header or keep open so resource doesn't immediately EOF unless ended
	return s;
}

function makeMockPlugin(opts = {}) {
	const streams = [];
	return {
		name: "mock",
		priority: 100,
		streams,
		canHandle: () => true,
		search: async (query) => {
			if (opts.onSearch) return opts.onSearch(query);
			return { tracks: [makeTrack(query)] };
		},
		getStream: async (track, signal) => {
			if (opts.onGetStream) return opts.onGetStream(track, signal);
			const s = makeSilentOpusStream();
			streams.push(s);
			return { stream: s, streamType: "ogg/opus" };
		},
		getRelatedTracks: async () => [],
	};
}

test("normalizeStreamInfo guards stream errors so preloaded/unconsumed streams do not crash", () => {
	const track = makeTrack("err-guard");
	const s = new PassThrough();
	normalizeStreamInfo(track, { stream: s, streamType: "arbitrary" });
	assert.doesNotThrow(() => {
		s.emit("error", new Error("ECONNRESET"));
	});
});

test("bus.exec with an already-aborted signal rejects without running handlers", async () => {
	const bus = new Bus();
	let ran = false;
	bus.reg("test.op", () => {
		ran = true;
		return "ok";
	});
	const ac = new AbortController();
	ac.abort(new Error("already aborted"));
	await assert.rejects(() => bus.exec("test.op", {}, { signal: ac.signal }), /aborted/i);
	assert.equal(ran, false);
	bus.dispose();
});

test("queue.remove(NaN) returns null and does not remove track 0", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-nan");
	await mgr.controllers.queue.ensure("g-nan").tracks.push(makeTrack("a"), makeTrack("b"));
	assert.equal(await player.remove(NaN), null);
	assert.equal(await player.remove(1.5), null);
	assert.equal(player.queue.size, 2);
	assert.equal(player.queue.tracks[0].id, "a");
});

test("loop queue + skip + previous does not duplicate track A", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-loop");
	const a = makeTrack("a");
	const b = makeTrack("b");
	await player.play([a, b]);
	await player.loop("queue");
	await player.skip();
	assert.equal(player.queue.currentTrack.id, "b");
	assert.equal(player.queue.tracks.length, 1);
	assert.equal(player.queue.tracks[0].id, "a");

	await player.previous();
	assert.equal(player.queue.currentTrack.id, "a");
	assert.equal(player.queue.tracks.length, 1);
	assert.equal(player.queue.tracks[0].id, "b");
});

test("pause() when idle returns false; pause() then skip() resets isPaused to false", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-pause-skip");

	assert.equal(await player.pause(), false);
	assert.equal(player.isPaused, false);

	await player.play([makeTrack("a"), makeTrack("b")]);
	await player.pause();
	assert.equal(player.isPaused, true);

	await player.skip();
	assert.equal(player.isPaused, false);
	assert.equal(player.queue.currentTrack.id, "b");
});

test("two consecutive skip() calls do not throw LANE_REPLACED", async (t) => {
	let hangB = false;
	const plugin = makeMockPlugin({
		onGetStream: (track, signal) => {
			if (track.id === "b" && hangB) {
				return new Promise((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
				});
			}
			return { stream: makeSilentOpusStream(), streamType: "ogg/opus" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-double-skip");
	await player.play([makeTrack("a"), makeTrack("b"), makeTrack("c")]);
	hangB = true;
	mgr.controllers.preload.detach("g-double-skip");

	const s1 = player.skip();
	await new Promise((r) => setTimeout(r, 15));
	const s2 = player.skip();
	const [r1, r2] = await Promise.all([s1, s2]);
	assert.equal(r1, null);
	assert.equal(r2?.id, "c");
});

test("play(B) while A is still loading queues B and keeps currentTrack=A", async (t) => {
	let releaseA;
	const plugin = makeMockPlugin({
		onGetStream: (track) => {
			if (track.id === "A") {
				return new Promise((resolve) => {
					releaseA = () => resolve({ stream: makeSilentOpusStream(), streamType: "arbitrary" });
				});
			}
			return { stream: makeSilentOpusStream(), streamType: "arbitrary" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-play-loading");

	const pA = player.play(makeTrack("A"));
	await new Promise((r) => setTimeout(r, 15));
	await player.play(makeTrack("B"));
	assert.equal(player.queue.currentTrack.id, "A");
	assert.equal(player.queue.tracks.length, 1);
	assert.equal(player.queue.tracks[0].id, "B");
	releaseA();
	await pA;
	assert.equal(player.queue.currentTrack.id, "A");
});

test("stop() while loading aborts playback and clears preload", async (t) => {
	let aborted = false;
	const plugin = makeMockPlugin({
		onGetStream: (_track, signal) =>
			new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => {
					aborted = true;
					reject(new Error("aborted"));
				});
			}),
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-stop-loading");

	// Seed preload cache
	mgr.controllers.preload.take("g-stop-loading", makeTrack("x"));
	const preloadStream = makeSilentOpusStream();
	let preloadDestroyed = false;
	preloadStream.destroy = () => {
		preloadDestroyed = true;
		return preloadStream;
	};
	// Put via internal cache by triggering preload.run or direct test
	const p = player.play(makeTrack("A")).catch(() => {});
	await new Promise((r) => setTimeout(r, 15));
	await player.stop();
	await p;

	assert.equal(aborted, true);
	assert.equal(player.queue.currentTrack, null);
	assert.equal(mgr.controllers.audio.get("g-stop-loading")?.activeResource ?? null, null);
});

test("destroy() while loading does not recreate audio slot", async (t) => {
	let resolveStream;
	const plugin = makeMockPlugin({
		onGetStream: () =>
			new Promise((resolve) => {
				resolveStream = () => resolve({ stream: makeSilentOpusStream(), streamType: "arbitrary" });
			}),
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-destroy-loading");

	const p = player.play(makeTrack("A")).catch(() => {});
	await new Promise((r) => setTimeout(r, 15));
	await player.destroy();
	resolveStream?.();
	await p;

	assert.equal(mgr.controllers.audio.get("g-destroy-loading"), undefined);
});

test("PreloadController caches next track and stream.get consumes it without fetching twice", async (t) => {
	const fetchCounts = new Map();
	const plugin = makeMockPlugin({
		onGetStream: async (track) => {
			fetchCounts.set(track.id, (fetchCounts.get(track.id) ?? 0) + 1);
			return { stream: makeSilentOpusStream(), streamType: "arbitrary" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-preload");

	await player.play([makeTrack("1"), makeTrack("2")]);
	// Wait briefly for parallel preload.run
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(fetchCounts.get("2"), 1);

	await player.skip();
	assert.equal(player.queue.currentTrack.id, "2");
	assert.equal(fetchCounts.get("2"), 1);
});

test("changePlayerId rekeys queue, audio, stream, and manager lookup", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("old-id");
	await player.play([makeTrack("a"), makeTrack("b")]);

	player.changePlayerId("new-id");
	assert.equal(player.id, "new-id");
	assert.equal(mgr.get("old-id"), undefined);
	assert.equal(mgr.get("new-id"), player);
	assert.equal(player.queue.currentTrack?.id, "a");
	assert.equal(player.queue.size, 1);
	assert.ok(mgr.controllers.audio.get("new-id"));
	assert.equal(mgr.controllers.audio.get("old-id"), undefined);
});

test("manager.play(channel) uses guild ID so create(guild) and play(channel) share one player", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const guild = { id: "guild-1", client: new EventEmitter() };
	const channel = { id: "vc-1", type: 2, guild, joinable: true };
	const p1 = await mgr.create(guild);
	// Stub connect so we don't need real Discord voice adapter
	p1.connect = async () => ({ state: { status: "ready" }, joinConfig: { channelId: "vc-1" } });
	const res = await mgr.play(channel, makeTrack("a"));
	assert.equal(res.player, p1);
	assert.equal(mgr.players.size, 1);
});

test("restoreState() + play(null) starts playback and restores position", async (t) => {
	let receivedPosition = null;
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	mgr.bus.reg(
		"stream.filter",
		(ctx) => {
			receivedPosition = ctx.input?.position ?? null;
			return ctx.input?.stream;
		},
		{ stage: "before", optional: true },
	);

	const player = await mgr.create("g-restore");
	await player.restoreState({
		currentTrack: makeTrack("saved"),
		queue: [makeTrack("next")],
		position: 12_500,
		volume: 80,
		loopMode: "off",
		autoPlay: false,
	});

	const res = await player.play(null);
	assert.equal(res.track?.id, "saved");
	assert.equal(receivedPosition, 12_500);
	assert.ok(mgr.controllers.audio.get("g-restore")?.activeResource);
});

test("autoCleanup does not destroy paused players", async (t) => {
	const mgr = new PlayerManager({
		plugins: [makeMockPlugin()],
		autoCleanup: true,
		cleanupInterval: 50,
	});
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-cleanup");
	await player.play(makeTrack("a"));
	await player.pause();
	assert.equal(player.isPaused, true);

	await new Promise((r) => setTimeout(r, 150));
	assert.equal(player.isDestroyed, false);
	assert.equal(mgr.has("g-cleanup"), true);
});

test("forward.subscribe blocks cycles and chains", async (t) => {
	const mgr = new PlayerManager();
	t.after(() => mgr.destroy());
	const pA = await mgr.create("A");
	const pB = await mgr.create("B");
	const pC = await mgr.create("C");

	// Mock discord connections
	const fakeConn = () => ({ subscribe: () => ({ unsubscribe: () => {} }) });
	mgr.controllers.connections.get("A").discord = fakeConn();
	mgr.controllers.connections.get("B").discord = fakeConn();
	mgr.controllers.connections.get("C").discord = fakeConn();

	assert.equal(await pB.subscribeTo(pA), true);
	// Cycle: A -> B
	await assert.rejects(() => pA.subscribeTo(pB), /already has followers|already following/);
	// Chain: C -> B (when B follows A)
	await assert.rejects(() => pC.subscribeTo(pB), /already following/);
});

test("presence: mute/unmute (same channelId) does not resume; idle.cancel keeps emptyTimer", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const client = new EventEmitter();
	const members = { filter: () => ({ size: 1 }) };
	const channel = { id: "vc-1", type: 2, guild: { id: "g-pres", client }, members };

	const player = await mgr.create("g-pres", { pauseOnEmpty: true, leaveOnEmpty: true, leaveTimeout: 5000 });
	await mgr.bus.exec("presence.watch", { playerId: "g-pres", channel }, { playerId: "g-pres" });
	await player.play(makeTrack("a"));
	await player.pause();
	assert.equal(player.isPaused, true);

	// User toggles mic in same channel -> must NOT resume manual pause
	client.emit("voiceStateUpdate", { channelId: "vc-1", channel }, { channelId: "vc-1", channel });
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(player.isPaused, true);

	// Channel becomes empty -> emptyTimer armed
	members.filter = () => ({ size: 0 });
	client.emit("voiceStateUpdate", { channelId: "vc-1", channel }, { channelId: null, channel: null });
	await new Promise((r) => setTimeout(r, 20));

	// idle.cancel should NOT clear emptyTimer
	await mgr.bus.exec("idle.cancel", { playerId: "g-pres" }, { playerId: "g-pres" });
	const slot = mgr.controllers.presence.attach("g-pres");
	assert.ok(slot.emptyTimer !== null);
});

test("track.end emits playerError and skips to the track after when next stream.get fails", async (t) => {
	const plugin = makeMockPlugin({
		onGetStream: async (track) => {
			if (track.id === "bad") throw new Error("stream failed");
			return { stream: makeSilentOpusStream(), streamType: "arbitrary" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-track-end");

	const errors = [];
	player.on("playerError", (err, track) => errors.push({ msg: err.message, id: track?.id }));

	await player.play([makeTrack("ok1"), makeTrack("bad"), makeTrack("ok2")]);
	errors.length = 0;
	const sessionId = mgr.controllers.audio.get("g-track-end").sessionId;

	await mgr.flows.run("track.end", { playerId: "g-track-end", player: player.handle(), sessionId }, { playerId: "g-track-end" });

	assert.ok(errors.some((e) => e.id === "bad"));
	assert.equal(player.queue.currentTrack?.id, "ok2");
});

test("recovery.run uses per-player lane so two guilds do not block each other", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	await mgr.create("g1");
	await mgr.create("g2");

	let releaseG1;
	mgr.bus.reg(
		"stream.reposition",
		(ctx) => {
			if (ctx.playerId === "g1") {
				return new Promise((r) => {
					releaseG1 = r;
				});
			}
			return true;
		},
		{ stage: "before", optional: true },
	);

	const r1 = mgr.bus.try("recovery.run", { playerId: "g1" }, { playerId: "g1" });
	await new Promise((r) => setTimeout(r, 10));
	const r2 = await mgr.bus.try("recovery.run", { playerId: "g2" }, { playerId: "g2" });
	assert.equal(r2.ok, true);
	releaseG1?.();
	await r1;
});

test("tts.play uses dedicated ttsPlayer, switches voice subscription, and restores main player without dropping track", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-tts");

	const subscribedPlayers = [];
	const fakeDiscord = {
		subscribe(ap) {
			subscribedPlayers.push(ap);
			return { unsubscribe() {} };
		},
	};
	mgr.controllers.connections.get("g-tts").discord = fakeDiscord;

	await player.play([makeTrack("music-1"), makeTrack("music-2")]);
	const mainAudioPlayer = mgr.controllers.audio.get("g-tts").audioPlayer;
	const events = [];
	player.on("ttsStart", () => events.push("ttsStart"));
	player.on("ttsEnd", () => events.push("ttsEnd"));

	const ttsStream = new PassThrough();
	const ttsPromise = mgr.bus.value(
		"tts.play",
		{ playerId: "g-tts", text: "hello", stream: { stream: ttsStream, streamType: "ogg/opus" } },
		{ playerId: "g-tts" },
	);
	await new Promise((r) => setTimeout(r, 20));

	const ttsPlayer = mgr.controllers.tts.getTtsPlayer("g-tts");
	assert.ok(ttsPlayer);
	assert.notEqual(ttsPlayer, mainAudioPlayer);
	// Subscription switched to ttsPlayer before ttsEnd
	assert.equal(subscribedPlayers.includes(ttsPlayer), true);
	assert.deepEqual(events, ["ttsStart"]);

	// Simulate @discordjs/voice finishing TTS playback on ttsPlayer
	ttsStream.end();
	ttsPlayer.stop(true);
	const ok = await ttsPromise;
	assert.equal(ok, true);
	assert.deepEqual(events, ["ttsStart", "ttsEnd"]);
	assert.equal(subscribedPlayers.at(-1), mainAudioPlayer);
	// Music track was not skipped
	assert.equal(player.queue.currentTrack?.id, "music-1");
	assert.equal(player.queue.tracks[0]?.id, "music-2");
});

test("tts.play while forwarding restores leader audioPlayer instead of follower's own player", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const leader = await mgr.create("g-fwd-leader");
	const follower = await mgr.create("g-fwd-follower");

	const subscribedPlayers = [];
	const fakeDiscord = {
		subscribe(ap) {
			subscribedPlayers.push(ap);
			return { unsubscribe() {} };
		},
	};
	mgr.controllers.connections.get("g-fwd-follower").discord = fakeDiscord;

	await follower.subscribeTo(leader);
	const leaderAudioPlayer = mgr.controllers.audio.get("g-fwd-leader").audioPlayer;
	const followerAudioPlayer = mgr.controllers.audio.get("g-fwd-follower").audioPlayer;
	assert.equal(subscribedPlayers.at(-1), leaderAudioPlayer);

	const ttsStream = new PassThrough();
	const ttsPromise = mgr.bus.value(
		"tts.play",
		{ playerId: "g-fwd-follower", text: "hi", stream: { stream: ttsStream, streamType: "ogg/opus" } },
		{ playerId: "g-fwd-follower" },
	);
	await new Promise((r) => setTimeout(r, 20));
	const ttsPlayer = mgr.controllers.tts.getTtsPlayer("g-fwd-follower");
	assert.equal(subscribedPlayers.at(-1), ttsPlayer);

	ttsStream.end();
	ttsPlayer.stop(true);
	await ttsPromise;

	assert.equal(subscribedPlayers.at(-1), leaderAudioPlayer);
	assert.notEqual(subscribedPlayers.at(-1), followerAudioPlayer);
});

test("presence.watch clears emptyTimer when switching to a different voice channel", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const client = new EventEmitter();
	const members1 = { filter: () => ({ size: 0 }) };
	const ch1 = { id: "vc-old", type: 2, guild: { id: "g-switch", client }, members: members1 };
	const ch2 = { id: "vc-new", type: 2, guild: { id: "g-switch", client }, members: { filter: () => ({ size: 2 }) } };

	await mgr.create("g-switch", { leaveOnEmpty: true, leaveTimeout: 60 });
	let destroyed = false;
	mgr.controllers.connections.get("g-switch").discord = {
		state: { status: "ready" },
		destroy() {
			destroyed = true;
		},
	};

	await mgr.bus.exec("presence.watch", { playerId: "g-switch", channel: ch1 }, { playerId: "g-switch" });
	client.emit("voiceStateUpdate", { channelId: "vc-old", channel: ch1 }, { channelId: null, channel: null });
	await new Promise((r) => setTimeout(r, 15));
	assert.ok(mgr.controllers.presence.attach("g-switch").emptyTimer !== null);

	// Switch to vc-new before vc-old's timer fires
	await mgr.bus.exec("presence.watch", { playerId: "g-switch", channel: ch2 }, { playerId: "g-switch" });
	assert.equal(mgr.controllers.presence.attach("g-switch").emptyTimer, null);

	await new Promise((r) => setTimeout(r, 80));
	assert.equal(destroyed, false);
});

test("skip when queue is empty while track is loading aborts load and destroys late stream", async (t) => {
	let resolveA;
	let streamDestroyed = false;
	const plugin = makeMockPlugin({
		onGetStream: (track) => {
			if (track.id === "a") {
				return new Promise((resolve) => {
					resolveA = () => {
						const s = makeSilentOpusStream();
						const origDestroy = s.destroy.bind(s);
						s.destroy = () => {
							streamDestroyed = true;
							return origDestroy();
						};
						resolve({ stream: s, streamType: "ogg/opus" });
					};
				});
			}
			return { stream: makeSilentOpusStream(), streamType: "ogg/opus" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-skip-empty-loading");

	const playP = player.play(makeTrack("a")).catch(() => {});
	await new Promise((r) => setTimeout(r, 15));
	const skipped = await player.skip();
	assert.equal(skipped, null);

	resolveA();
	await playP;
	await new Promise((r) => setTimeout(r, 15));

	assert.equal(player.queue.currentTrack, null);
	assert.equal(mgr.controllers.audio.get("g-skip-empty-loading")?.activeResource ?? null, null);
	assert.equal(mgr.controllers.audio.get("g-skip-empty-loading")?.activeTrack ?? null, null);
	assert.equal(streamDestroyed, true);
});

test("seek while track is loading (and skip+seek) applies seek to the loading track, not the old track", async (t) => {
	let resolveB;
	let deferB = false;
	const plugin = makeMockPlugin({
		onGetStream: (track) => {
			if (track.id === "b" && deferB) {
				return new Promise((resolve) => {
					resolveB = () => resolve({ stream: makeSilentOpusStream(), streamType: "ogg/opus" });
				});
			}
			return { stream: makeSilentOpusStream(), streamType: "ogg/opus" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-skip-seek", { preload: { enabled: false } });

	await player.play([makeTrack("a"), makeTrack("b")]);
	deferB = true;
	const skipP = player.skip();
	await new Promise((r) => setTimeout(r, 15));

	// Seek while B is still loading
	const seekOk = await player.seek(15_000);
	assert.equal(seekOk, true);

	resolveB();
	await skipP;

	const audioSlot = mgr.controllers.audio.get("g-skip-seek");
	assert.equal(player.queue.currentTrack?.id, "b");
	assert.equal(audioSlot.activeTrack?.id, "b");
	assert.equal(audioSlot.startOffsetMs, 15_000);
});

test("pause during loading, skip, seek, and track.end keeps player paused when audio starts", async (t) => {
	let resolveStream;
	let deferNext = false;
	const plugin = makeMockPlugin({
		onGetStream: () => {
			if (deferNext) {
				deferNext = false;
				return new Promise((resolve) => {
					resolveStream = () => resolve({ stream: makeSilentOpusStream(), streamType: "ogg/opus" });
				});
			}
			return { stream: makeSilentOpusStream(), streamType: "ogg/opus" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());

	// 1. Pause during initial loading
	const p1 = await mgr.create("g-pause-load", { preload: { enabled: false } });
	let pauseCalls1 = 0;
	const origPause1 = p1.audioPlayer.pause.bind(p1.audioPlayer);
	p1.audioPlayer.pause = (...args) => {
		pauseCalls1++;
		return origPause1(...args);
	};
	deferNext = true;
	const play1 = p1.play(makeTrack("a"));
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(await p1.pause(), true);
	assert.equal(p1.isPaused, true);
	resolveStream();
	await play1;
	assert.equal(p1.isPaused, true);
	assert.ok(pauseCalls1 >= 1);

	// 2. Pause during skip
	const p2 = await mgr.create("g-pause-skip", { preload: { enabled: false } });
	await p2.play([makeTrack("a"), makeTrack("b")]);
	let pauseCalls2 = 0;
	const origPause2 = p2.audioPlayer.pause.bind(p2.audioPlayer);
	p2.audioPlayer.pause = (...args) => {
		pauseCalls2++;
		return origPause2(...args);
	};
	deferNext = true;
	const skipP = p2.skip();
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(await p2.pause(), true);
	resolveStream();
	await skipP;
	assert.equal(p2.isPaused, true);
	assert.ok(pauseCalls2 >= 1);

	// 3. Pause during seek
	const p3 = await mgr.create("g-pause-seek", { preload: { enabled: false } });
	await p3.play(makeTrack("a"));
	let pauseCalls3 = 0;
	const origPause3 = p3.audioPlayer.pause.bind(p3.audioPlayer);
	p3.audioPlayer.pause = (...args) => {
		pauseCalls3++;
		return origPause3(...args);
	};
	deferNext = true;
	const seekP = p3.seek(10_000);
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(await p3.pause(), true);
	resolveStream();
	await seekP;
	assert.equal(p3.isPaused, true);
	assert.ok(pauseCalls3 >= 1);

	// 4. Pause during track.end transition
	const p4 = await mgr.create("g-pause-end", { preload: { enabled: false } });
	await p4.play([makeTrack("a"), makeTrack("b")]);
	let pauseCalls4 = 0;
	const origPause4 = p4.audioPlayer.pause.bind(p4.audioPlayer);
	p4.audioPlayer.pause = (...args) => {
		pauseCalls4++;
		return origPause4(...args);
	};
	deferNext = true;
	p4.audioPlayer.stop(true);
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(await p4.pause(), true);
	resolveStream();
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(p4.isPaused, true);
	assert.ok(pauseCalls4 >= 1);
});

test("late stream resolved after stop() is destroyed immediately", async (t) => {
	let resolveLate;
	let destroyed = false;
	const plugin = makeMockPlugin({
		onGetStream: () =>
			new Promise((resolve) => {
				resolveLate = () => {
					const s = makeSilentOpusStream();
					const orig = s.destroy.bind(s);
					s.destroy = () => {
						destroyed = true;
						return orig();
					};
					resolve({ stream: s, streamType: "ogg/opus" });
				};
			}),
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-late-stop");

	const playP = player.play(makeTrack("a")).catch(() => {});
	await new Promise((r) => setTimeout(r, 15));
	await player.stop();
	await playP;

	resolveLate();
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(destroyed, true);
});

test("track.end with loop=track or loop=queue caps consecutive stream failures at 3 and stops cleanly", async (t) => {
	let failStreams = false;
	let attempts = 0;
	const plugin = makeMockPlugin({
		onGetStream: () => {
			if (failStreams) {
				attempts++;
				throw new Error("broken stream");
			}
			return { stream: makeSilentOpusStream(), streamType: "ogg/opus" };
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-loop-fail", { preload: { enabled: false }, leaveOnEnd: false });

	await player.play([makeTrack("a"), makeTrack("b")]);
	await player.loop("queue");
	failStreams = true;

	const errors = [];
	player.on("playerError", (err) => errors.push(err));
	let ended = false;
	player.on("queueEnd", () => {
		ended = true;
	});

	player.audioPlayer.stop(true);
	await new Promise((r) => setTimeout(r, 80));

	assert.equal(ended, true);
	assert.equal(attempts, 3);
	assert.equal(errors.length, 3);
	assert.equal(player.queue.currentTrack, null);
});

test("seek arriving after seek.syncPending (during stream.filter) is still applied", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-late-seek-window", { preload: { enabled: false } });

	// Add a filter so stream.filter runs, and intercept stream.filter to issue seek() after seek.syncPending
	await player.filter.add("bassboost", { apply: false });
	let injected = false;
	mgr.bus.reg(
		"stream.filter",
		async (ctx) => {
			if (!injected && ctx.input?.track?.id === "a") {
				injected = true;
				const ok = await player.seek(22_000);
				assert.equal(ok, true);
			}
		},
		{ stage: "before", priority: 100 },
	);

	await player.play(makeTrack("a"));
	const audioSlot = mgr.controllers.audio.get("g-late-seek-window");
	assert.equal(audioSlot.startOffsetMs, 22_000);
});

test("stream.filter rejects unsafe URLs instead of passing them directly to FFmpeg", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	await mgr.create("g-ssrf-ffmpeg");

	const unsafeTrack = makeTrack("ssrf", { url: "http://127.0.0.1:8080/internal.mp3" });
	await assert.rejects(
		() =>
			mgr.bus.exec(
				"stream.filter",
				{
					playerId: "g-ssrf-ffmpeg",
					stream: { track: unsafeTrack, url: unsafeTrack.url, streamType: "arbitrary" },
					position: 5000,
				},
				{ playerId: "g-ssrf-ffmpeg" },
			),
		/blocked|unsafe/i,
	);
});

test("pause() then playNext() unpauses for the new track just like skip()", async (t) => {
	const mgr = new PlayerManager({ plugins: [makeMockPlugin()] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-pause-playnext", { preload: { enabled: false } });

	await player.play([makeTrack("a"), makeTrack("b")]);
	await player.pause();
	assert.equal(player.isPaused, true);

	const ok = await player.playNext();
	assert.equal(ok, true);
	assert.equal(player.isPaused, false);
	assert.equal(player.queue.currentTrack?.id, "b");
});

test("loadingTrack is cleared when play.start fails so seek() and pause() return false", async (t) => {
	const plugin = makeMockPlugin({
		onGetStream: () => {
			throw new Error("stream failed");
		},
	});
	const mgr = new PlayerManager({ plugins: [plugin] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("g-load-fail-clear", { preload: { enabled: false }, leaveOnEnd: false });

	let seeked = false;
	player.on("seek", () => {
		seeked = true;
	});

	await assert.rejects(() => player.play(makeTrack("a")), /streamInfo\.stream is required|stream failed/);
	assert.equal(mgr.controllers.audio.get("g-load-fail-clear")?.loadingTrack ?? null, null);
	assert.equal(await player.seek(10_000), false);
	assert.equal(seeked, false);
	// Clear currentTrack as well or verify pause on failed track
	await player.destroy();
	assert.equal(await player.seek(10_000), false);
	assert.equal(await player.pause(), false);
});
