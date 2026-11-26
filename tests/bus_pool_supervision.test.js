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

test("Player getters read from PlayerDataRegistry without querySync and player.queue/filter are Bus facades", async (t) => {
	const mgr = new PlayerManager({ autoCleanup: false });
	t.after(() => mgr.destroy());

	const player = await mgr.create("guild-facade");
	let querySyncCalls = 0;
	const origQuerySync = player.bus.querySync.bind(player.bus);
	player.bus.querySync = (...args) => {
		querySyncCalls += 1;
		return origQuerySync(...args);
	};

	// Reading getters must not touch querySync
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
	assert.equal(querySyncCalls, 0, "Player getters must read from PlayerDataRegistry without calling querySync");

	// player.queue and player.filter must not expose raw controller instances
	assert.notEqual(player.queue, mgr.controllers.queue.states.get("guild-facade"));
	assert.notEqual(player.filter, mgr.controllers.filter.engines.get("guild-facade"));

	// Mutations through player.queue go through Bus
	const busTypes = [];
	player.bus.on(BUS_CHANNEL.request, (req) => busTypes.push(req.type));
	player.queue.add({ id: "t1", title: "T1", url: "https://example.com/1", duration: 1000, requestedBy: "u1", source: "test" });
	assert.ok(busTypes.includes("queue.add"), "player.queue.add must dispatch through Bus");
	assert.equal(player.queueSize, 1);
});
