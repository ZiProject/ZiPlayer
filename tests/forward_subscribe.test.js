const test = require("node:test");
const assert = require("node:assert/strict");

const { Bus, createSharedControllers, PlaybackMode, playerDataMap } = require("../ziplayer/dist");

function setup({ followerConn = true, leaderConn = false, leaderAudio = true } = {}) {
	const bus = new Bus();
	const audio = { leader: { id: "leader-audio" }, follower: { id: "follower-audio" } };
	const calls = [];
	playerDataMap(bus, "controller.connection.slots").set("f", { connection: followerConn ? {} : null });
	playerDataMap(bus, "controller.connection.slots").set("l", { connection: leaderConn ? {} : null });
	playerDataMap(bus, "controller.playback.slots").set("f", { audioPlayer: audio.follower });
	playerDataMap(bus, "controller.playback.slots").set("l", { audioPlayer: leaderAudio ? audio.leader : null });
	const { forward } = createSharedControllers({ bus });
	bus.handle("test", "queue.clear", () => undefined, { replace: true });
	bus.handle("test", "queue.setCurrent", () => undefined, { replace: true });
	bus.handle("test", "volume.set", () => undefined, { replace: true });
	bus.handle("test", "connection.setAudioPlayer", ({ audioPlayer }, ctx) => {
		calls.push({ playerId: ctx.playerId, audioPlayer });
	}, { replace: true });
	forward.attach("l");
	forward.attach("f");
	return { bus, forward, audio, calls };
}

test("requestRpcSync cannot drive forward.subscribe (regression: why subscribeTo must be async)", (t) => {
	const { bus } = setup();
	t.after(() => bus.dispose());
	assert.throws(() => bus.dispatchSync("f", "forward.subscribe", { leader: "l" }), /asynchronous/);
});

test("follower subscribes to a leader that has no voice connection (e.g. WebAudio-only)", async (t) => {
	const { bus, forward, audio, calls } = setup({ leaderConn: false });
	t.after(() => bus.dispose());

	assert.equal(await bus.dispatch("f", "forward.subscribe", { leader: "l" }), true);
	assert.equal(forward.playbackMode("f"), PlaybackMode.FORWARD);
	assert.deepEqual(
		calls.filter((c) => c.playerId === "f").map((c) => c.audioPlayer),
		[audio.leader],
	);

	assert.equal(bus.dispatchSync("f", "forward.unsubscribe", {}), true);
	assert.equal(forward.playbackMode("f"), PlaybackMode.NATIVE);
	assert.equal(calls.at(-1).audioPlayer, audio.follower);
});

test("subscribe is refused without a follower voice connection or a leader audio player", async (t) => {
	const noFollowerConn = setup({ followerConn: false });
	t.after(() => noFollowerConn.bus.dispose());
	assert.equal(await noFollowerConn.bus.dispatch("f", "forward.subscribe", { leader: "l" }), false);

	const noLeaderAudio = setup({ leaderAudio: false });
	t.after(() => noLeaderAudio.bus.dispose());
	assert.equal(await noLeaderAudio.bus.dispatch("f", "forward.subscribe", { leader: "l" }), false);
});
