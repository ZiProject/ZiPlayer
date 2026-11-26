const test = require("node:test");
const assert = require("node:assert/strict");

const { Bus, createSharedControllers, PlaybackMode, BUS_EVENT, playerDataMap } = require("../ziplayer/dist");

test("forward mode ignores queue-empty leave and clears pending timers", async (t) => {
	const bus = new Bus();
	const { lifecycle } = createSharedControllers({ bus });
	const playerId = "g1";
	const forwardState = { mode: PlaybackMode.NATIVE };
	const queueState = { tracks: [] };
	let requestCount = 0;

	playerDataMap(bus, "controller.forward.states").set(playerId, forwardState);
	playerDataMap(bus, "controller.queue.states").set(playerId, queueState);

	const originalRequest = bus.request.bind(bus);
	bus.request = (...args) => {
		requestCount += 1;
		return originalRequest(...args);
	};

	lifecycle.attach(playerId, { leaveOnEmpty: true, leaveTimeout: 50 }, () => undefined);

	forwardState.mode = PlaybackMode.FORWARD;
	queueState.tracks = [];
	bus.publish(playerId, BUS_EVENT.queueChanged, queueState.tracks);
	lifecycle.scheduleLeave(playerId, "queue-empty");
	assert.equal(requestCount, 0);

	forwardState.mode = PlaybackMode.NATIVE;
	lifecycle.scheduleLeave(playerId, "queue-empty");
	assert.equal(requestCount, 0);

	forwardState.mode = PlaybackMode.FORWARD;
	bus.publish(playerId, BUS_EVENT.forwardModeStart, {});
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.equal(requestCount, 0);

	t.after(() => {
		lifecycle.detach(playerId);
		bus.dispose();
	});
});

test("queue-end leave is not blocked by a stale current track", async (t) => {
	const bus = new Bus();
	const { lifecycle } = createSharedControllers({ bus });
	const playerId = "stale-current-track";
	let requestCount = 0;

	playerDataMap(bus, "controller.forward.states").set(playerId, { mode: PlaybackMode.NATIVE });
	playerDataMap(bus, "controller.queue.states").set(playerId, { tracks: [], currentTrack: { id: "ended-track" } });
	bus.request = async () => {
		requestCount++;
	};

	lifecycle.attach(playerId, { leaveOnEnd: true, leaveTimeout: 20 }, () => undefined);
	bus.publish(playerId, BUS_EVENT.queueEnd, {});
	await new Promise((resolve) => setTimeout(resolve, 50));

	assert.equal(requestCount, 1, "an ended currentTrack reference must not prevent disconnecting");

	t.after(() => {
		lifecycle.detach(playerId);
		bus.dispose();
	});
});
