"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { PlayerManager } = require("../ziplayer/dist");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => ({ id, title: id, url: "https://ex/" + id, source: "x", duration: 100000 });

/** Manager with `play.start` replaced by a recorder, so no audio pipeline is needed. */
async function setup() {
	const manager = new PlayerManager();
	const player = await manager.create("g1");
	const started = [];
	manager.bus.reg("play.start", (ctx) => (started.push(ctx.input.track.id), ctx.stop()), { stage: "before" });
	return { manager, player, started, queue: manager.controllers.queue.ensure("g1") };
}

/** Pause inside `name` after the built-in handler has run. */
function gate(manager, name) {
	let release, entered;
	const reached = new Promise((r) => (entered = r));
	const open = new Promise((r) => (release = r));
	manager.bus.reg(name, async () => (entered(), await open), { priority: -50 });
	return { reached, release };
}

const paths = [
	["skip()", "next.pick", (q) => ((q.currentTrack = T("A")), (q.tracks = [T("B")])), (p) => p.skip()],
	["playNext()", "next.pick", (q) => (q.tracks = [T("B")]), (p) => p.playNext()],
	["play() resume", "next.pick", (q) => (q.tracks = [T("B")]), (p) => p.play()],
	["previous()", "queue.previous", (q) => (q.currentTrack = T("A")), (p) => p.previous()],
];

for (const [label, step, seed, act] of paths) {
	test(`stop() while ${label} is picking a track starts nothing`, async () => {
		const { manager, player, started, queue } = await setup();
		try {
			seed(queue);
			const g = gate(manager, step);
			const pending = act(player);
			await g.reached;
			await player.stop();
			g.release();
			await pending;
			assert.deepEqual(started, []);
		} finally {
			await manager.destroy();
		}
	});
}

test("stop() during search resolves play() with no track instead of rejecting", async () => {
	const { manager, player, started } = await setup();
	try {
		manager.bus.reg("search.resolve", () => new Promise(() => {}), { stage: "before" });
		const pending = player.play("query");
		await sleep(20);
		await player.stop();
		const result = await pending;
		assert.equal(result.track, null);
		assert.deepEqual(started, []);
	} finally {
		await manager.destroy();
	}
});

test("changePlayerId() during play() keeps the track on the renamed player", async () => {
	const { manager, player, started } = await setup();
	try {
		let release;
		manager.bus.reg("search.resolve", () => new Promise((r) => (release = () => r({ tracks: [T("song")] }))), {
			stage: "before",
		});
		const pending = player.play("query");
		await sleep(20);
		player.changePlayerId("g2");
		release();
		await pending;
		assert.deepEqual(started, ["song"]);
		assert.equal(player.queue.currentTrack?.id, "song");
		assert.equal(manager.controllers.queue.get("g1"), undefined);
	} finally {
		await manager.destroy();
	}
});

test("stop() cancels the running and the queued TTS", async () => {
	const { manager, player } = await setup();
	try {
		const say = (text) =>
			manager.bus.try(
				"tts.play",
				{ playerId: "g1", text, stream: { stream: new PassThrough(), streamType: "raw" } },
				{ playerId: "g1" },
			);
		const both = Promise.all([say("one"), say("two")]);
		await sleep(50);
		await player.stop();
		for (const result of await both) assert.equal(result.error?.code, "ABORTED");
	} finally {
		await manager.destroy();
	}
});
