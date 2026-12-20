const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { Bus } = require("../ziplayer/dist/bus/index.js");
const { FlowRegistry, registerDefaultFlows } = require("../ziplayer/dist/flows/index.js");
const { createControllers } = require("../ziplayer/dist/controllers/index.js");

const mkTrack = (id) => ({
	id,
	title: `T${id}`,
	url: `https://example.com/t/${id}`,
	duration: 600_000,
	source: "mock",
	requestedBy: "u",
});

function setup() {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const c = createControllers(bus);
	const calls = { getStream: 0, recreate: [] };
	c.plugins.addPlugin({
		name: "mock",
		version: "1",
		priority: 10,
		canHandle: (q) => q.startsWith("https://example.com") || q.includes("mock"),
		search: async (q) => ({ tracks: [mkTrack("1")], query: q, source: "mock" }),
		getStream: async (track) => {
			calls.getStream++;
			return {
				stream: new Readable({ read() {} }),
				streamType: "ogg/opus",
				track,
				recreate: async (pos) => (calls.recreate.push(pos), new Readable({ read() {} })),
			};
		},
		getRelatedTracks: async () => [],
	});
	const id = "g1";
	c.audio.ensure(id, { volume: 80 });
	const player = { id, options: { extractorTimeout: 5000 }, hasFilters: false };
	const cleanup = () => {
		c.detachPlayer(id);
		c.dispose();
		bus.dispose();
	};
	return { bus, flows, c, calls, id, player, cleanup };
}

test("bus mode first: after-stage handlers still run once a value was found", async () => {
	const bus = new Bus();
	const ran = [];
	bus.reg("x", () => (ran.push("main1"), "A"));
	bus.reg("x", () => (ran.push("main2"), "B"));
	bus.reg("x", (ctx) => (ran.push(`after:${ctx.results.join(",")}`), undefined), { stage: "after" });
	const out = await bus.exec("x", null, { mode: "first" });
	assert.deepEqual(ran, ["main1", "after:A"]);
	assert.deepEqual(out, ["A", undefined]);
	assert.equal(bus.recent({ kind: "exec", name: "x" })[0].status, "ok", "first-mode early exit is not a ctx.stop()");
	bus.dispose();
});

test("play.start commits the winning StreamInfo to the stream slot (stream.get after-stage ran)", async () => {
	const { bus, flows, c, id, player, cleanup } = setup();
	await flows.run("play.request", { playerId: id, query: "mock song", requestedBy: "u", player }, { playerId: id });
	assert.ok(c.stream.get(id)?.current, "slot.current must be the playing stream");
	cleanup();
});

test("seek recreates the stream at the position instead of re-fetching and seeking in ffmpeg", async () => {
	const { bus, flows, calls, id, player, cleanup } = setup();
	await flows.run("play.request", { playerId: id, query: "mock song", requestedBy: "u", player }, { playerId: id });
	await flows.run(
		"stream.reposition",
		{ playerId: id, player, track: mkTrack("1"), position: 5000, reason: "seek" },
		{ playerId: id },
	);
	assert.deepEqual(calls.recreate, [5000]);
	assert.equal(calls.getStream, 1, "plugin.getStream must not be called again");
	cleanup();
});

test("a stale track.end (session changed) does not advance the queue", async () => {
	const { bus, flows, c, id, player, cleanup } = setup();
	await flows.run("play.request", { playerId: id, query: "mock song", requestedBy: "u", player }, { playerId: id });
	const slot = c.audio.get(id);
	const before = bus.recent({ kind: "exec", name: "next.pick" }).length;
	const r = await bus.try(
		"track.end",
		{ playerId: id, player, track: slot.activeTrack, sessionId: slot.sessionId - 1, reason: "end" },
		{ playerId: id },
	);
	assert.ok(r.ok);
	assert.equal(bus.recent({ kind: "exec", name: "next.pick" }).length, before);
	cleanup();
});

test("natural track end keeps the player's filters (AudioController hands the player handle to track.end)", async () => {
	const { bus, flows, c, id, player, cleanup } = setup();
	player.hasFilters = true;
	c.audio.playerResolver = () => player;
	await bus.exec("filter.set", { playerId: id, filters: ["bass"] }, { playerId: id });
	await flows.run("play.request", { playerId: id, query: "mock one", requestedBy: "u", player }, { playerId: id });
	await bus.exec("queue.add", { playerId: id, tracks: [mkTrack("2")], track: mkTrack("2") }, { playerId: id });
	const mark = bus.recent().length;
	c.audio.get(id).audioPlayer.stop(true); // AudioPlayer goes idle by itself -> AudioController -> track.end
	await new Promise((r) => setTimeout(r, 800));
	const names = bus
		.recent()
		.slice(mark)
		.filter((r) => r.kind === "exec")
		.map((r) => r.name);
	assert.ok(names.includes("stream.filter"), `stream.filter missing from ${names.join(",")}`);
	cleanup();
});

test("preload / TTS / save calling stream.get never replace the stream that is playing", async () => {
	const { bus, flows, c, id, player, cleanup } = setup();
	await flows.run("play.request", { playerId: id, query: "mock one", requestedBy: "u", player }, { playerId: id });
	const playing = c.stream.get(id).current;
	assert.ok(playing);
	await bus.exec("stream.get", { playerId: id, track: mkTrack("9") }, { playerId: id, mode: "first" }); // what preload.run does
	assert.equal(c.stream.get(id).current, playing);
	cleanup();
});

test("play.next starts playback when idle and prepends to queue head when already playing", async () => {
	const { bus, flows, c, id, player, cleanup } = setup();
	// 1. Idle: play.next with query string searches & starts playing
	await flows.run("play.next", { playerId: id, query: "mock first", requestedBy: "u", player }, { playerId: id });
	assert.equal(c.queue.get(id).currentTrack?.id, "1");
	assert.equal(c.queue.get(id).tracks.length, 0);

	// 2. Normal play.request queues track "2" at the tail
	await flows.run("play.request", { playerId: id, query: mkTrack("2"), requestedBy: "u", player }, { playerId: id });
	assert.deepEqual(
		c.queue.get(id).tracks.map((t) => t.id),
		["2"],
	);

	// 3. While playing: play.next with Track inserts at front of queue (before "2")
	await flows.run("play.next", { playerId: id, query: mkTrack("3"), requestedBy: "u", player }, { playerId: id });
	assert.deepEqual(
		c.queue.get(id).tracks.map((t) => t.id),
		["3", "2"],
	);
	cleanup();
});
