const test = require("node:test");
const assert = require("node:assert/strict");

const {
	Bus,
	BUS_REQUEST,
	BUS_OUTPUT,
	PlaybackOrchestrator,
	createPlaybackOrchestrator,
	QueueController,
	PlaybackSessionController,
	Player,
	playerDataMap,
} = require("../ziplayer/dist");

const waitFor = async (predicate) => {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.ok(predicate(), "condition was not met in time");
};

const createHarness = ({ autoPlay = false, related = [] } = {}) => {
	const playerId = "test-guild-skip-abort";
	const bus = new Bus();
	const queueController = new QueueController(bus);
	const queue = queueController.attach(playerId);
	const sessionController = new PlaybackSessionController(bus);
	sessionController.attach(playerId);
	const played = [];

	bus.handle("test", "resource.create", () => ({}), { replace: true });
	bus.handle("test", "preload.has", () => false, { replace: true });
	bus.handle("test", "preload.cancel", () => {}, { replace: true });
	bus.handle("test", "controller.stream.replace", ({ streamInfo }) => ({
		stream: streamInfo.stream,
		inputType: streamInfo.inputType,
	}), { replace: true });
	bus.handle("test", "controller.track.loadWithRecovery", async (track) => ({ track, stream: { stream: null, remote: false } }), { replace: true });
	bus.handle("test", "controller.track.resetRecovery", () => {}, { replace: true });
	bus.handle("test", "controller.transition.plan", () => ({
		enabled: false,
		durationMs: 0,
		waitForBeat: false,
		beatAlignMaxWaitMs: 0,
	}), { replace: true });
	bus.handle("test", "controller.volume.target", () => 1, { replace: true });
	bus.handle("test", "controller.playback.play", ({ session }) => {
		played.push(session.track.id);
	}, { replace: true });
	bus.handle("test", "controller.playback.stop", () => {}, { replace: true });
	bus.handle("test", "plugin.relatedTracks", async () => related ?? [], { replace: true });
	bus.onInput(BUS_REQUEST.preloadRequest, (event) => {
		bus.emitOutput({
			type: BUS_OUTPUT.preloadReady,
			requestId: event.requestId,
			track: event.track,
			playerId: event.playerId,
		});
	});

	queue.setAutoPlay(autoPlay);
	const orchestrator = createPlaybackOrchestrator(bus, { sessionController });
	orchestrator.attach(playerId);

	const player = new Player(playerId, bus);

	return {
		bus,
		playerId,
		queue,
		orchestrator,
		sessionController,
		played,
		player,
		setTransitionSettings: (s) => {
			playerDataMap(bus, "controller.transition.states").set(playerId, s);
		},
	};
};

test("Normal skip returns true and advances to the next track", async () => {
	const harness = createHarness();
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };

	await harness.bus.action(
		harness.playerId,
		{ type: "PLAY", track: trackA },
		{
			requestId: "req-1",
			signal: new AbortController().signal,
			priority: 10,
		},
	);
	harness.queue.add(trackB);

	const result = await harness.player.skip();
	assert.equal(result, true, "Normal skip should return true");

	await waitFor(() => harness.played.includes("track-b"));
	assert.equal(harness.sessionController.current(harness.playerId)?.track?.id, "track-b");

	await harness.orchestrator.dispose();
	harness.player.destroy();
});

test("Skip aborted before execution returns false and preserves active state and queue", async () => {
	const harness = createHarness();
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };

	await harness.bus.action(
		harness.playerId,
		{ type: "PLAY", track: trackA },
		{
			requestId: "req-1",
			signal: new AbortController().signal,
			priority: 10,
		},
	);
	harness.queue.add(trackB);

	const abortController = new AbortController();
	abortController.abort();

	const result = await harness.player.skip({ signal: abortController.signal });
	assert.equal(result, false, "Pre-aborted skip should return false");

	// Active session remains trackA and queue still contains trackB
	assert.equal(harness.sessionController.current(harness.playerId)?.track?.id, "track-a");
	assert.equal(harness.queue.getTracks().length, 1);
	assert.equal(harness.queue.getTracks()[0].id, "track-b");

	await harness.orchestrator.dispose();
	harness.player.destroy();
});

test("Skip aborted during prepare phase returns false and does not commit new track", async () => {
	const harness = createHarness();
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };

	await harness.bus.action(
		harness.playerId,
		{ type: "PLAY", track: trackA },
		{
			requestId: "req-1",
			signal: new AbortController().signal,
			priority: 10,
		},
	);
	harness.queue.add(trackB);

	const abortController = new AbortController();

	// Intercept transition fade to simulate async prepare phase and abort midway
	harness.bus.handle("test", "transition.fadeOutCurrent", async () => {
		abortController.abort();
		await new Promise((r) => setTimeout(r, 10));
	}, { replace: true });

	// Enable transition so fadeOutCurrent is triggered
	harness.setTransitionSettings({ enabled: true, durationMs: 50 });

	const skipPromise = harness.player.skip({ signal: abortController.signal });
	const result = await skipPromise;

	assert.equal(result, false, "Skip aborted during prepare must return false");
	// Should not have committed track-b as new playing session
	assert.notEqual(harness.sessionController.current(harness.playerId)?.track?.id, "track-b");

	await harness.orchestrator.dispose();
	harness.player.destroy();
});

test("Queued skip aborted externally resolves false without mutating playback or queue", async () => {
	const harness = createHarness();
	const trackA = { id: "track-a", title: "Track A", duration: 180000 };
	const trackB = { id: "track-b", title: "Track B", duration: 180000 };
	let releaseLoad;
	let notifyLoadStarted;
	const loadStarted = new Promise((resolve) => {
		notifyLoadStarted = resolve;
	});
	const loadGate = new Promise((resolve) => {
		releaseLoad = resolve;
	});
	harness.bus.handle("test", "controller.track.loadWithRecovery", async (track) => {
		notifyLoadStarted();
		await loadGate;
		return { track, stream: { stream: null, remote: false } };
	}, { replace: true });

	const firstAction = harness.player.action({ type: "PLAY", track: trackA });
	await loadStarted;
	harness.queue.add(trackB);
	const abortController = new AbortController();
	const queuedSkip = harness.player.skip({ signal: abortController.signal });
	abortController.abort();
	releaseLoad();
	await firstAction;

	assert.equal(await queuedSkip, false);
	assert.equal(harness.sessionController.current(harness.playerId)?.track?.id, "track-a");
	assert.deepEqual(
		harness.queue.getTracks().map((track) => track.id),
		["track-b"],
	);
	await harness.orchestrator.dispose();
	harness.player.destroy();
});
