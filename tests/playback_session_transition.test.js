const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const {
	Player,
	Bus,
	PlaybackOrchestrator,
	createPlaybackOrchestrator,
	PlaybackSession,
	QueueController,
	PlaybackSessionController,
	TrackLoader,
	BUS_REQUEST,
	BUS_OUTPUT,
	CONTROLLER_RPC,
	PLAYER_RPC,
} = require("../ziplayer/dist");

const waitFor = async (predicate) => {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.ok(predicate(), "condition was not met in time");
};

const createOrchestrator = ({ autoPlay, related, relatedResolver, loop = "off", preloadController } = {}) => {
	const playerId = "test-guild";
	const globalBus = new Bus();
	const queueController = new QueueController(globalBus);
	const queue = queueController.attach(playerId);
	const sessionController = new PlaybackSessionController(globalBus);
	sessionController.attach(playerId);
	const played = [];
	const errors = [];
	const trackLoader = new TrackLoader(globalBus);
	trackLoader.attach(playerId, {
		context: {},
		resolvers: [async (track) => ({ stream: new Readable({ read() {} }), type: "arbitrary" })],
	});
	globalBus.handle("test", "preload.has", ({ track }) => Boolean(preloadController?.has?.(playerId, track)), { replace: true });
	globalBus.handle("test", "preload.cancel", () => undefined, { replace: true });
	globalBus.handle("test", "resource.create", ({ stream, track }) => ({ stream, metadata: track }), { replace: true });
	globalBus.handle(
		"test",
		"controller.stream.replace",
		({ streamInfo, session }) => ({
			sessionId: session.id,
			session,
			track: session.track,
			stream: streamInfo.stream,
			streamId: null,
			inputType: streamInfo.inputType,
		}),
		{ replace: true },
	);
	globalBus.handle("test", "controller.playback.stop", () => true, { replace: true });
	globalBus.handle("test", "controller.track.resetRecovery", () => undefined, { replace: true });
	globalBus.handle(
		"test",
		"controller.playback.play",
		({ session }) => {
			played.push(session.track.id);
			return undefined;
		},
		{ replace: true },
	);
	globalBus.handle("test", "plugin.relatedTracks", relatedResolver ?? (async () => related ?? []), { replace: true });
	globalBus.subscribe(playerId, "TRACK_ERROR", (event) => errors.push(event.error?.message ?? String(event.error)));
	globalBus.onInput(BUS_REQUEST.preloadRequest, (event) => {
		globalBus.emitOutput({
			type: BUS_OUTPUT.preloadReady,
			requestId: event.requestId,
			track: event.track,
			playerId: event.playerId,
		});
	});
	queue.setAutoPlay(autoPlay);
	queue.setLoop(loop);
	const orchestrator = createPlaybackOrchestrator(globalBus, { sessionController });
	orchestrator.attach(playerId);
	return { bus: globalBus, playerId, queueController: queue, orchestrator, played, errors, trackLoader };
};

const context = () => ({
	requestId: "test-request",
	signal: new AbortController().signal,
	priority: 10,
});

const play = (harness, track) => harness.bus.action(harness.playerId, { type: "PLAY", track }, context());

test("playing search candidates queues only the first match unless the result is a playlist", async () => {
	const searchResult = {
		tracks: [
			{ id: "match-1", title: "Best Match", duration: 180000 },
			{ id: "match-2", title: "Similar Match", duration: 180000 },
			{ id: "match-3", title: "Another Similar Match", duration: 180000 },
		],
	};
	const candidatesHarness = createOrchestrator();
	candidatesHarness.bus.handle("test", PLAYER_RPC.search, async () => searchResult, { replace: true });

	const playResult = await candidatesHarness.bus.dispatch(candidatesHarness.playerId, CONTROLLER_RPC.play, {
		query: "song title",
		requestedBy: "user",
	});

	assert.equal(playResult.track.id, "match-1");
	assert.deepEqual(
		candidatesHarness.queueController.snapshot().map((track) => track.id),
		[],
	);
	await candidatesHarness.orchestrator.dispose();
	candidatesHarness.queueController.dispose();

	const playlistHarness = createOrchestrator();
	playlistHarness.bus.handle(
		"test",
		PLAYER_RPC.search,
		async () => ({
			...searchResult,
			playlist: { name: "Album" },
		}),
		{ replace: true },
	);

	const playlistPlayResult = await playlistHarness.bus.dispatch(playlistHarness.playerId, CONTROLLER_RPC.play, {
		query: "album title",
		requestedBy: "user",
	});

	assert.equal(playlistPlayResult.track.id, "match-1");
	assert.deepEqual(
		playlistHarness.queueController.snapshot().map((track) => track.id),
		["match-2", "match-3"],
	);
	await playlistHarness.orchestrator.dispose();
	playlistHarness.queueController.dispose();
});

test("autoplay starts the related track after TRACK_END", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator({ autoPlay: true, related: [trackB] });

	await play(harness, trackA);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB);

	assert.deepEqual(harness.played, ["track-a", "track-b"], harness.errors.join("; "));
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("the next session keeps a valid signal after the ended session is destroyed", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator({ autoPlay: true, related: [trackB] });

	await play(harness, trackA);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB);

	const nextSession = harness.orchestrator.getCurrentSession(harness.playerId);
	assert.equal(endedSession.signal.aborted, true);
	assert.equal(nextSession.signal.aborted, false);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("related tracks resolve and set willNext even when autoplay is disabled", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	let resolveCount = 0;
	const harness = createOrchestrator({
		autoPlay: false,
		related: [trackB],
		relatedResolver: async () => {
			resolveCount++;
			return [trackB];
		},
	});

	await play(harness, trackA);
	assert.equal(resolveCount, 1);
	assert.deepEqual(harness.queueController.relatedTracks, [trackB]);
	assert.equal(harness.queueController.willNext, trackB);

	harness.bus.event(harness.playerId, {
		type: "TRACK_END",
		session: harness.orchestrator.getCurrentSession(harness.playerId).snapshot(),
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(harness.orchestrator.getCurrentSession(harness.playerId).track, trackA);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("related-track generation failure is reported and still reaches queue-end fallback once", async () => {
	const trackA = { id: "track-related-failure", title: "Track A", duration: 180000 };
	const failure = new Error("related track lookup failed");
	const harness = createOrchestrator({
		autoPlay: true,
		relatedResolver: async () => {
			throw failure;
		},
	});
	const streamErrors = [];
	let queueEndCount = 0;
	harness.bus.subscribe(harness.playerId, "streamError", (event) => streamErrors.push(event.error));
	harness.bus.subscribe(harness.playerId, "queueEnd", () => queueEndCount++);

	await play(harness, trackA);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => queueEndCount === 1);

	assert.ok(streamErrors.includes(failure));
	assert.equal(queueEndCount, 1);
	assert.equal(harness.orchestrator.getCurrentSession(harness.playerId).status, "ended");
	assert.deepEqual(harness.played, ["track-related-failure"]);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("failed queued-track start restores transition guards and retries on a later queue change", async () => {
	const trackA = { id: "track-start-failure", title: "Track A", duration: 180000 };
	const trackB = { id: "track-start-failure-next", title: "Track B", duration: 180000 };
	const trackC = { id: "track-start-retry", title: "Track C", duration: 180000 };
	const harness = createOrchestrator();
	const streamErrors = [];
	harness.bus.subscribe(harness.playerId, "streamError", (event) => streamErrors.push(event.error));

	await play(harness, trackA);
	harness.queueController.add(trackB);
	let startAttempts = 0;
	harness.bus.handle(
		"test",
		"playback.start",
		() => {
			startAttempts++;
			if (startAttempts === 1) throw new Error("queued track start failed");
		},
		{ replace: true },
	);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => streamErrors.length === 1);
	const trackEnd = harness.orchestrator.states.get(harness.playerId).trackEnd;
	assert.equal(trackEnd.isTransitioning, false);
	assert.equal(trackEnd.isWaitingForQueue, true);

	harness.queueController.add(trackC);
	trackEnd.onQueueChanged();
	await trackEnd.waitForQueue(new AbortController().signal);
	assert.equal(startAttempts, 2);
	assert.equal(trackEnd.isWaitingForQueue, false);
	assert.equal(trackEnd.isTransitioning, false);
	assert.equal(streamErrors[0].message, "queued track start failed");
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("loop off advances to the queued track after TRACK_END", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator();

	await play(harness, trackA);
	harness.queueController.add(trackB);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB);

	assert.deepEqual(harness.played, ["track-a", "track-b"], harness.errors.join("; "));
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("loop track repeats the current track without retaining an autoplay hint", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator({ autoPlay: true, related: [trackB], loop: "track" });

	await play(harness, trackA);
	assert.equal(harness.queueController.willNext, null);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.id !== endedSession.id);

	assert.equal(harness.orchestrator.getCurrentSession(harness.playerId).track, trackA);
	assert.equal(harness.queueController.willNext, null);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("loop queue cycles back to the first track after the queue ends", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator({ loop: "queue" });

	await play(harness, trackA);
	harness.queueController.add(trackB);
	let endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB);

	endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackA);

	assert.deepEqual(harness.played, ["track-a", "track-b", "track-a"]);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("Bus PLAY starts a replacement track without legacy orchestrator arguments", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator();

	await play(harness, trackA);
	await play(harness, trackB);

	assert.deepEqual(harness.played, ["track-a", "track-b"], harness.errors.join("; "));
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("Player.play resolves true when the next session is not materialized yet", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator();
	const player = Object.create(Player.prototype);
	player.bus = harness.bus;
	player.updatePlayerId(harness.playerId);
	player.playOperation = Promise.resolve(false);
	player.playGeneration = 0;
	player.playAbortController = null;
	player.action = async () => {};

	await player.play(trackA);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	assert.ok(endedSession);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(
		() =>
			!harness.orchestrator.getCurrentSession(harness.playerId) ||
			harness.orchestrator.getCurrentSession(harness.playerId)?.status === "ended",
	);

	const result = await player.play(trackB);
	assert.ok(result);
	assert.equal(result.track.id, "track-b");
	await waitFor(() => harness.played.at(-1) === "track-b");
	assert.deepEqual(harness.played.slice(-1), ["track-b"], harness.errors.join("; "));
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("TrackLoader promotes the existing preloaded stream instead of resolving again", async () => {
	const track = { id: "track-preloaded", title: "Preloaded", duration: 180000 };
	const preloadedStream = { name: "preloaded-stream" };
	let takeCount = 0;
	const loader = new TrackLoader(undefined, {
		takePreloaded: (playerId, requestedTrack) => {
			assert.equal(playerId, "test-guild");
			assert.equal(requestedTrack, track);
			takeCount++;
			return { track, stream: preloadedStream };
		},
	});
	loader.attach("test-guild", {
		context: {},
		resolvers: [
			() => {
				throw new Error("stream resolver should not run");
			},
		],
	});
	const session = new PlaybackSession();
	session.begin(track);

	const loaded = await loader.loadWithRecovery("test-guild", track, session);
	assert.equal(takeCount, 1);
	assert.equal(loaded.stream.stream, preloadedStream);
});

test("TrackLoader rejects new loads after dispose", async () => {
	const loader = new TrackLoader();
	loader.attach("test-guild", { context: {}, resolvers: [] });
	loader.dispose();

	await assert.rejects(() => loader.load("test-guild", { id: "disposed-track", title: "Disposed" }, new PlaybackSession()), {
		message: "TrackLoader is disposed",
	});
});

test("Player.getTime follows the active session across track transitions and seek", () => {
	const bus = new Bus();
	const guildId = "test-guild";
	const { PlayerDataRegistry } = require("../ziplayer/dist");
	const registry = PlayerDataRegistry.for(bus);
	const playbackSlots = registry.playerDataMap("controller.playback.slots");
	const queueStates = registry.playerDataMap("controller.queue.states");

	let activeSession = new PlaybackSession();
	const track1 = { id: "track-1", title: "Track 1", duration: 180000 };
	const track2 = { id: "track-2", title: "Track 2", duration: 240000 };

	activeSession.begin(track1);
	activeSession.markPlaying();
	activeSession.updatePosition(12000);
	playbackSlots.set(guildId, { activeSession });
	queueStates.set(guildId, { currentTrack: track1 });

	const player = new Player(guildId, bus);
	assert.equal(player.getTime().current, 12000);

	activeSession = new PlaybackSession();
	activeSession.begin(track2);
	activeSession.markPlaying();
	playbackSlots.set(guildId, { activeSession });
	queueStates.set(guildId, { currentTrack: track2 });
	assert.equal(activeSession.position, 0);
	assert.equal(player.getTime().current, 0);

	activeSession.updatePosition(42000);
	assert.equal(player.getTime().current, 42000);
	player.destroy();
});

test("stop invalidates an in-flight play RPC", async () => {
	const bus = new Bus();
	const guildId = "test-guild";
	bus.handle(
		"test",
		"play",
		async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return true;
		},
		{ replace: true },
	);
	const player = Object.create(Player.prototype);
	player.bus = bus;
	player.guildId = guildId;
	player.playOperation = Promise.resolve(false);
	player.playGeneration = 0;
	player.playAbortController = null;
	player.action = async () => {};

	const playResult = player.play({
		id: "track-a",
		title: "Track A",
		url: "url",
		duration: 1000,
		requestedBy: "test",
		source: "test",
	});
	await new Promise((resolve) => setTimeout(resolve, 2));
	player.stop();

	assert.equal(await playResult, false);
	bus.disposePlayer(guildId);
});

test("Bus materializes seek and queueEnd public events", () => {
	const bus = new Bus();
	const guildId = "test-guild";
	const events = [];
	bus.subscribe(guildId, "seek", (event) => events.push(event));
	bus.subscribe(guildId, "queueEnd", (event) => events.push(event));
	const track = { id: "track-a", title: "Track A", url: "url", duration: 1000, requestedBy: "test", source: "test" };

	bus.event(guildId, { type: "seek", track, position: 250 });
	bus.event(guildId, { type: "queueEnd" });

	assert.equal(events[0].track, track);
	assert.equal(events[0].position, 250);
	assert.equal(events[1].type, "queueEnd");
	bus.disposePlayer(guildId);
});

test("PreloadManager manages StreamInfo directly without AudioResource and preserves stream metadata on promotion", async () => {
	const { PreloadManager, StreamManager } = require("../ziplayer/dist");
	const { Readable } = require("stream");

	const streamManager = new StreamManager();
	const trackB = { id: "track-b", title: "Track B", duration: 200000 };
	const sourceStream = new Readable({ read() {} });

	let streamRequested = false;
	const preloadManager = new PreloadManager();
	preloadManager.attach("test-guild", {
		streamManager,
		debug: () => {},
		getNextTrack: () => trackB,
		getStream: async () => {
			streamRequested = true;
			return { stream: sourceStream, type: "webm/opus", inputType: 1 };
		},
		isDestroyed: () => false,
		isEnabled: () => true,
	});

	await preloadManager.preloadNextTrack("test-guild");
	assert.ok(streamRequested);
	assert.ok(preloadManager.hasValidPreload("test-guild", trackB));

	// Preloaded stream should NOT be in flowing mode (not drained by StreamManager data counter)
	assert.notEqual(sourceStream.readableFlowing, true);

	// Promote preloaded track
	const promoted = preloadManager.takePreloaded("test-guild", trackB);
	assert.ok(promoted);
	assert.equal(promoted.track, trackB);
	assert.equal(promoted.stream, sourceStream);
	assert.equal(promoted.streamInfo?.type, "webm/opus");
	assert.equal(promoted.streamInfo?.inputType, 1);

	// Preload slot should now be empty and not valid
	assert.equal(preloadManager.hasValidPreload("test-guild", trackB), false);

	preloadManager.dispose();
	streamManager.dispose();
});

test("Next after a natural end that found no autoplay candidate still enters autoplay", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	let related = [];
	const harness = createOrchestrator({ autoPlay: true, relatedResolver: async () => related });

	await play(harness, trackA);
	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	// Natural end, autoplay has nothing to offer yet: the session ends and the player waits.
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => endedSession.status === "ended");
	assert.deepEqual(harness.played, ["track-a"]);

	// Later related tracks become available; pressing Next must reach autoplay although no track is live.
	related = [trackB];
	await harness.bus.action(harness.playerId, { type: "SKIP" }, context());
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB);
	assert.deepEqual(harness.played, ["track-a", "track-b"], harness.errors.join("; "));
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("an explicit stop is not revived by Next through autoplay", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const harness = createOrchestrator({ autoPlay: true, related: [trackB] });

	await play(harness, trackA);
	await harness.bus.action(harness.playerId, { type: "STOP" }, context());
	await harness.bus.action(harness.playerId, { type: "SKIP" }, context());
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(harness.played, ["track-a"]);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("a manual skip that takes over during TRACK_END autoplay lookup does not start a second track", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	const trackC = { id: "track-c", title: "Track C", duration: 180000 };
	const releases = [];
	let blocking = false;
	const harness = createOrchestrator({
		autoPlay: true,
		relatedResolver: async () => {
			if (!blocking) return [trackB];
			await new Promise((resolve) => releases.push(resolve));
			return [trackB];
		},
	});

	await play(harness, trackA);
	const session = harness.orchestrator.getCurrentSession(harness.playerId);
	blocking = true;
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: session.snapshot() });
	await waitFor(() => releases.length === 1); // TRACK_END is now waiting for related tracks

	harness.bus.dispatchSync(harness.playerId, "queue.add", { track: trackC });
	const skipped = harness.bus.action(harness.playerId, { type: "SKIP" }, context());
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackC);

	// Unblock every pending related lookup (TRACK_END's and the new track's own preparation).
	for (let i = 0; i < 20; i++) {
		releases.splice(0).forEach((release) => release());
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	await skipped;
	assert.deepEqual(harness.played, ["track-a", "track-c"], "TRACK_END must not start a second track after the skip");
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});

test("PreloadManager preloads willNext when queue is empty in autoplay mode", async () => {
	const { Readable } = require("node:stream");
	const { Bus, PreloadManager, QueueController, StreamManager } = require("../ziplayer/dist");
	const playerId = "test-guild-autoplay-preload";
	const bus = new Bus();
	const queueController = new QueueController(bus);
	const queue = queueController.attach(playerId);
	queue.setAutoPlay(true);

	const autoplayTrack = { id: "track-autoplay", title: "Autoplay Track", duration: 180000 };
	queue.setWillNext(autoplayTrack);

	const streamManager = new StreamManager();
	const sourceStream = new Readable({ read() {} });
	let resolvedTrack = null;
	bus.handle("test", "stream.resolve", async ({ track }) => {
		resolvedTrack = track;
		return { stream: sourceStream, type: "webm/opus", inputType: 1 };
	});

	const preloadManager = new PreloadManager(bus);
	preloadManager.attach(playerId, {
		streamManager,
		debug: () => {},
		isDestroyed: () => false,
		isEnabled: () => true,
	});

	const ok = await preloadManager.preloadNextTrack(playerId);
	assert.equal(ok, true);
	assert.equal(resolvedTrack?.id, "track-autoplay");
	assert.equal(preloadManager.hasValidPreload(playerId, autoplayTrack), true);

	preloadManager.dispose();
	streamManager.dispose();
	queueController.detach(playerId);
});

test("TRACK_END reuses prepared willNext in autoplay mode", async () => {
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB1 = { id: "track-b1", title: "Track B1", duration: 180000 };
	const trackB2 = { id: "track-b2", title: "Track B2", duration: 180000 };
	const harness = createOrchestrator({
		autoPlay: true,
		relatedResolver: async () => [trackB1, trackB2],
	});

	await play(harness, trackA);
	// Simulate prepareAutoplay having selected trackB2 as willNext (e.g. random pick from pool)
	harness.bus.dispatchSync(harness.playerId, "queue.willNext", { track: trackB2 });

	const endedSession = harness.orchestrator.getCurrentSession(harness.playerId);
	harness.bus.event(harness.playerId, { type: "TRACK_END", session: endedSession.snapshot() });
	await waitFor(() => harness.orchestrator.getCurrentSession(harness.playerId)?.track === trackB2);

	assert.deepEqual(harness.played, ["track-a", "track-b2"]);
	await harness.orchestrator.dispose();
	harness.queueController.dispose();
});
