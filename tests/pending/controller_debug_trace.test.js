const test = require("node:test");
const assert = require("node:assert/strict");

const {
	createSharedControllers,
	BUS_CHANNEL,
	BUS_REQUEST,
	BUS_OUTPUT,
	CONTROLLER_RPC,
	PlaybackSession,
	traceBusSignal,
} = require("../ziplayer/dist");

// `debugSink` used to be an accepted-but-unused parameter of `createSharedControllers`.
// ConnectionController/PreloadController/ResourceRefreshController/AntiStuckController now log
// through it, using `traceBusSignal` so the old "[From]->[To]:label" picture that used to be
// baked into the wire value is still visible — but only in debug output.

const collectDebug = () => {
	const lines = [];
	return { lines, debugSink: (message) => lines.push(String(message)) };
};

test("ConnectionController logs traceBusSignal(connectionConnect) when handling the request", async () => {
	const { lines, debugSink } = collectDebug();
	const { connection, bus } = createSharedControllers({ debugSink });
	connection.attach("g1", {});

	bus.emit(BUS_CHANNEL.request, {
		requestId: "r1",
		playerId: "g1",
		type: BUS_REQUEST.connectionConnect,
		payload: {
			type: BUS_REQUEST.connectionConnect,
			requestId: "r1",
			playerId: "g1",
			channel: { id: "c1", guild: { id: "g1", voiceAdapterCreator: () => {} } },
		},
		timestamp: Date.now(),
		signal: new AbortController().signal,
		kind: "request",
	});
	await new Promise((resolve) => setImmediate(resolve));

	assert.ok(
		lines.some((line) => line.includes(traceBusSignal(BUS_REQUEST.connectionConnect)) && line.includes("guild=g1")),
		`expected a debug line with "${traceBusSignal(BUS_REQUEST.connectionConnect)}", got: ${JSON.stringify(lines)}`,
	);
});

test("PreloadController logs traceBusSignal(preloadRequest) when request() is called", () => {
	const { lines, debugSink } = collectDebug();
	const { preload, preloadManager } = createSharedControllers({ debugSink });
	preload.attach("g1");
	preloadManager.attach("g1", { requestLoad: async () => null });

	const track = { id: "t1", title: "t1", url: "https://example.com/t1", duration: 1000, requestedBy: "tester", source: "test" };
	void preload.request("g1", track).catch(() => {});

	assert.ok(
		lines.some((line) => line.includes(traceBusSignal(BUS_REQUEST.preloadRequest)) && line.includes("g1")),
		`expected a debug line with "${traceBusSignal(BUS_REQUEST.preloadRequest)}", got: ${JSON.stringify(lines)}`,
	);
});

test("AntiStuckController logs recovery trace signals when antiStuckReport is dispatched", async () => {
	const { lines, debugSink } = collectDebug();
	const { antiStuck, bus } = createSharedControllers({ debugSink });
	antiStuck.attach("g1", { enabled: true, retryDelayMs: 0, debug: debugSink });
	const track = { id: "t1", title: "t1", url: "https://example.com/t1", duration: 1000, requestedBy: "tester", source: "test" };
	const session = new PlaybackSession();
	session.begin(track);
	session.markPlaying(0);

	const ok = await bus.dispatch("g1", CONTROLLER_RPC.antiStuckReport, {
		session,
		reason: "audio player error: Stream stalled 3 times. Aborting",
		immediate: true,
		handlers: {
			retry: async () => true,
			skip: async () => {},
		},
	});

	assert.equal(ok, true);
	assert.ok(
		lines.some(
			(line) =>
				line.includes("[AntiStuckController]") &&
				line.includes(traceBusSignal(BUS_OUTPUT.recoveryRetrying)) &&
				line.includes("guild=g1"),
		),
		`expected retrying debug line, got: ${JSON.stringify(lines)}`,
	);
	assert.ok(
		lines.some(
			(line) =>
				line.includes("[AntiStuckController]") &&
				line.includes(traceBusSignal(BUS_OUTPUT.recoveryRecovered)) &&
				line.includes("guild=g1"),
		),
		`expected recovered debug line, got: ${JSON.stringify(lines)}`,
	);
});
