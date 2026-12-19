const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const { Bus, BUS_CHANNEL, PlayerManager } = require("../ziplayer/dist");

test("Bus is an EventEmitter pool: controller ignores unknown commands, acks owned command, and returns result", async () => {
	const bus = new Bus({ ackTimeoutMs: 80 });
	const phases = [];
	bus.on(BUS_CHANNEL.status, (status) => phases.push({ phase: status.phase, type: status.type, controller: status.controller }));

	let ignoredCount = 0;
	bus.on(BUS_CHANNEL.request, (req) => {
		if (req.type !== "demo.ping") {
			ignoredCount += 1;
			return;
		}
		bus.ack(req, "DemoController");
		setTimeout(() => {
			bus.replyResult(req, { pong: req.payload.value + 1 }, "DemoController");
		}, 15);
	});

	assert.ok(bus instanceof EventEmitter);

	const result = await bus.dispatch("guild-1", "demo.ping", { value: 41 });
	assert.deepEqual(result, { pong: 42 });
	assert.equal(ignoredCount, 0);
	assert.deepEqual(
		phases.map((p) => p.phase),
		["request", "ack", "result"],
	);
	assert.equal(phases[1].controller, "DemoController");
	assert.equal(phases[2].controller, "DemoController");
	bus.dispose();
});

test("Bus supervises requests and rejects when no controller acknowledges within ackTimeoutMs", async () => {
	const bus = new Bus({ ackTimeoutMs: 40 });
	const rejected = [];
	const statuses = [];
	bus.on(BUS_CHANNEL.rejected, (evt) => rejected.push(evt));
	bus.on(BUS_CHANNEL.status, (s) => statuses.push(s));

	// A controller that listens but ignores this command
	bus.on(BUS_CHANNEL.request, (req) => {
		if (req.type === "other.command") bus.ack(req, "OtherController");
	});

	await assert.rejects(
		() => bus.dispatch("guild-1", "unhandled.command", { x: 1 }),
		(err) => err.name === "BusRequestError" && err.reason === "unhandled" && /No controller acknowledged/.test(err.message),
	);

	assert.equal(rejected.length, 1);
	assert.equal(rejected[0].type, "unhandled.command");
	assert.equal(rejected[0].reason, "unhandled");
	assert.deepEqual(
		statuses.map((s) => s.phase),
		["request", "rejected"],
	);
	bus.dispose();
});

test("Player getters read from PlayerDataRegistry and Bus removes legacy query/rpc methods", async (t) => {
	const mgr = new PlayerManager({ autoCleanup: false });
	t.after(() => mgr.destroy());

	const player = await mgr.create("guild-facade");

	// Legacy query/rpc methods are removed from Bus
	assert.equal(player.bus.querySync, undefined);
	assert.equal(player.bus.query, undefined);
	assert.equal(player.bus.registerQuery, undefined);
	assert.equal(player.bus.requestRpc, undefined);
	assert.equal(player.bus.requestRpcSync, undefined);
	assert.equal(player.bus.registerRpc, undefined);

	// Reading getters works directly from PlayerDataRegistry
	void player.currentTrack;
	void player.volume;
	void player.isPlaying;
	void player.isPaused;
	void player.isIdle;
	void player.isBuffering;
	void player.queueSize;
	void player.upcomingTracks;
	void player.previousTracks;
	void player.availablePlugins;
	void player.extensionNames;
	void player.getTime();
	void player.getProgressBar();

	// player.queue and player.filter read directly from PlayerDataRegistry
	assert.equal(player.queue, mgr.controllers.queue.states.get("guild-facade"));
	assert.equal(player.filter, mgr.controllers.filter.engines.get("guild-facade"));

	// Player.setVolume dispatches through Bus
	const busTypes = [];
	player.bus.on(BUS_CHANNEL.request, (req) => busTypes.push(req.type));
	player.setVolume(55);
	assert.ok(busTypes.includes("volume.set"), "player.setVolume must dispatch through Bus");
	assert.equal(player.volume, 55);
});

test("Bus fixes: action waits for all sync listeners, duplicate handle throws, unhandled rejects immediately, and correlationId is separate", async () => {
	const bus = new Bus();

	// 1. Unhandled request rejects immediately when ackTimeoutMs is 0
	const t0 = Date.now();
	await assert.rejects(
		() => bus.dispatch("g1", "no.such.command", {}),
		(err) => err?.name === "BusRequestError" && err.reason === "unhandled",
	);
	assert.ok(Date.now() - t0 < 50, "unhandled request must reject immediately without waiting 200ms");

	// 2. Duplicate handle registration throws unless replace: true
	bus.handle("ctrl-1", "shared.cmd", () => "ok");
	assert.throws(() => bus.handle("ctrl-2", "shared.cmd", () => "dup"), /already registered/);

	// 3. action() with 2 synchronous listeners waits for both and surfaces second listener's error
	let secondRan = false;
	bus.onAction(() => undefined, "sync-first");
	bus.onAction(() => {
		secondRan = true;
		throw new Error("second listener failed");
	}, "sync-second");
	const requests = [];
	bus.on(BUS_CHANNEL.request, (req) => {
		if (req.kind === "action") requests.push(req);
	});
	await assert.rejects(() => bus.action("g1", { type: "STOP" }, { requestId: "parent-req-1" }), /second listener failed/);
	assert.equal(secondRan, true);
	assert.equal(requests.length, 1);
	assert.notEqual(requests[0].requestId, "parent-req-1");
	assert.equal(requests[0].correlationId, "parent-req-1");

	bus.dispose();
});
