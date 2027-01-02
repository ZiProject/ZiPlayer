"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PlayerManager } = require("../ziplayer/dist");
const { AudioPlayerStatus } = require("../ziplayer/node_modules/@discordjs/voice");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A player that looks like it is audibly playing track A, with every gain write recorded. */
async function playing(fade = { volumeMs: 120, skipMs: 150 }) {
	const manager = new PlayerManager();
	const player = await manager.create("g1", { fade });
	const slot = manager.controllers.audio.ensure("g1");
	const gains = [];
	const calls = [];
	const volume = {
		volume: 1,
		setVolume(v) {
			this.volume = v;
			gains.push(v);
		},
	};
	const resource = { ended: false, volume };
	let status = AudioPlayerStatus.Playing;
	Object.defineProperty(slot.audioPlayer, "state", { get: () => ({ status }), configurable: true });
	slot.audioPlayer.stop = () => (calls.push("stop"), (status = AudioPlayerStatus.Idle), true);
	slot.activeResource = resource;
	slot.activeTrack = { id: "A", title: "A" };
	const queue = manager.controllers.queue.ensure("g1");
	queue.currentTrack = slot.activeTrack;
	queue.tracks = [{ id: "B", title: "B", url: "u", source: "x" }];
	let destroyed = false;
	manager.controllers.stream.ensure("g1").current = { destroy: () => (destroyed = true) };
	const started = [];
	manager.bus.reg("play.start", (c) => (started.push(c.input.track.id), c.stop()), { stage: "before" });
	return { manager, player, slot, resource, volume, gains, calls, started, oldStreamDestroyed: () => destroyed };
}

const falling = (values) => values.every((v, i) => i === 0 || v <= values[i - 1] + 1e-9);

test("setVolume ramps down over volumeMs", async () => {
	const t = await playing();
	try {
		t.player.setVolume(20);
		await sleep(250);
		assert.ok(t.gains.length >= 3, "several steps, not one jump");
		assert.ok(falling(t.gains));
		assert.equal(t.volume.volume, 0.2);
		assert.equal(t.player.volume, 20);
	} finally {
		await t.manager.destroy();
	}
});

test("a new setVolume replaces the running ramp and continues from the current gain", async () => {
	const t = await playing({ volumeMs: 200, skipMs: 0 });
	try {
		t.player.setVolume(0);
		await sleep(100);
		const middle = t.volume.volume;
		assert.ok(middle > 0 && middle < 1);
		t.gains.length = 0;
		t.player.setVolume(100);
		await sleep(40);
		assert.ok(t.gains[0] >= middle - 1e-9 && t.gains[0] < middle + 0.3, "no jump");
		await sleep(260);
		assert.equal(t.volume.volume, 1);
	} finally {
		await t.manager.destroy();
	}
});

test("volumeMs: 0 applies the volume at once", async () => {
	const t = await playing({ volumeMs: 0, skipMs: 0 });
	try {
		t.player.setVolume(30);
		assert.deepEqual(t.gains, [0.3]);
	} finally {
		await t.manager.destroy();
	}
});

test("skip() fades the old track out while the next one is already being fetched", async () => {
	const t = await playing();
	try {
		await t.player.skip();
		assert.deepEqual(t.started, ["B"], "the next track does not wait for the fade");
		assert.deepEqual(t.calls, [], "old audio is still playing");
		assert.equal(t.oldStreamDestroyed(), false);
		await sleep(300);
		assert.ok(t.gains.length >= 3 && falling(t.gains));
		assert.equal(t.volume.volume, 0);
		assert.deepEqual(t.calls, ["stop"], "nothing replaced it, so it is stopped");
		assert.equal(t.oldStreamDestroyed(), true);
	} finally {
		await t.manager.destroy();
	}
});

for (const [label, act] of [
	["stop()", (t) => t.player.stop()],
	["destroy()", (t) => t.player.destroy()],
]) {
	test(`${label} during the skip fade cuts at once and releases the old stream`, async () => {
		const t = await playing({ volumeMs: 0, skipMs: 1000 });
		try {
			await t.player.skip();
			await act(t);
			assert.equal(t.oldStreamDestroyed(), true);
			assert.ok(t.calls.includes("stop"));
			const after = t.gains.length;
			await sleep(100);
			assert.equal(t.gains.length, after, "the fade timer is gone");
		} finally {
			await t.manager.destroy();
		}
	});
}

test("a second skip() during the fade does not cut the fading audio", async () => {
	const t = await playing({ volumeMs: 0, skipMs: 200 });
	try {
		t.manager.controllers.queue.ensure("g1").tracks.push({ id: "C", title: "C", url: "u", source: "x" });
		await t.player.skip();
		await t.player.skip();
		assert.deepEqual(t.started, ["B", "C"]);
		assert.deepEqual(t.calls, []);
		await sleep(350);
		assert.deepEqual(t.calls, ["stop"]);
	} finally {
		await t.manager.destroy();
	}
});

test("skipMs: 0 keeps the immediate cut", async () => {
	const t = await playing({ volumeMs: 0, skipMs: 0 });
	try {
		await t.player.skip();
		assert.deepEqual(t.calls, ["stop"]);
		assert.equal(t.oldStreamDestroyed(), true);
	} finally {
		await t.manager.destroy();
	}
});

test("a new track that is ready mid-fade overwrites the old one and is not stopped later", async () => {
	const t = await playing({ volumeMs: 0, skipMs: 250 });
	try {
		const played = [];
		t.slot.audioPlayer.play = (r) => played.push(r);
		await t.player.skip();
		await sleep(60);
		const next = { ended: false, volume: { volume: 1, setVolume() {} } };
		await t.manager.bus.exec("audio.play", { playerId: "g1", resource: next, track: { id: "B" } }, { playerId: "g1" });
		assert.deepEqual(played, [next]);
		assert.equal(t.oldStreamDestroyed(), true);
		const after = t.gains.length;
		await sleep(300);
		assert.equal(t.gains.length, after, "the old ramp is cancelled");
		assert.deepEqual(t.calls, [], "the new track is not stopped by the old fade timer");
	} finally {
		await t.manager.destroy();
	}
});

test("with the PCM mixer, skip() fades the slots and setVolume() ramps the master gain", async () => {
	const t = await playing({ volumeMs: 400, skipMs: 500 });
	try {
		const mixer = [];
		t.slot.mixer = {
			destroyed: false,
			fadeOut: (ms) => mixer.push(["fadeOut", ms]),
			setMasterGain: (gain, ms) => mixer.push(["gain", gain, ms]),
			activeSlots: () => [],
			removeAllListeners() {},
			destroy() {
				this.destroyed = true;
			},
		};
		t.player.setVolume(50);
		await t.player.skip();
		assert.deepEqual(mixer, [
			["gain", 0.5, 400],
			["fadeOut", 500],
		]);
		assert.equal(t.slot.mixer.destroyed, false, "the mixer stays open for the fade and the next track");
	} finally {
		await t.manager.destroy();
	}
});

test("with crossfade off, the track after a skip fades in from silence", async () => {
	const t = await playing({ volumeMs: 0, skipMs: 150 });
	try {
		const { PassThrough } = require("node:stream");
		await t.player.skip();
		const state = {
			playerId: "g1",
			player: t.player.handle(),
			track: { id: "B", title: "B" },
			stream: { stream: new PassThrough(), streamType: "ogg/opus" },
		};
		const run = (name) => t.manager.bus.exec(name, state, { playerId: "g1" });
		await run("resource.create");
		const gains = [];
		const set = state.resource.volume.setVolume.bind(state.resource.volume);
		assert.equal(state.resource.volume.volume, 0, "created silent");
		state.resource.volume.setVolume = (v) => (gains.push(v), set(v));
		t.slot.audioPlayer.play = () => {};
		await run("audio.play");
		await run("fade.in");
		assert.ok(gains.length >= 3, "several steps");
		assert.ok(
			gains.every((v, i) => i === 0 || v >= gains[i - 1] - 1e-9),
			"rising",
		);
		assert.equal(state.resource.volume.volume, 1);
		state.resource.playStream.destroy(); // closes the FFmpeg process this resource started
		state.stream.stream.end();
	} finally {
		await t.manager.destroy();
	}
});
