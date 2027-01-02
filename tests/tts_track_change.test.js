"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { execFileSync } = require("node:child_process");
const { PlayerManager, PcmCrossfadeMixer } = require("../ziplayer/dist");
const { AudioPlayerStatus, StreamType } = require("../ziplayer/node_modules/@discordjs/voice");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	while (!pred() && Date.now() < deadline) await sleep(20);
}
const silence = (seconds) => Buffer.alloc(192000 * seconds);
const T = (id) => ({ id, title: id, url: "https://ex/" + id, source: "x" });

/** A priority-mode player that is "playing" track A through a real mixer drained in real time. */
async function mixing() {
	const manager = new PlayerManager();
	const player = await manager.create("g1", { tts: { mode: "priority", fadeMs: 0 } });
	const slot = manager.controllers.audio.ensure("g1");
	let status = AudioPlayerStatus.Playing;
	let stops = 0;
	Object.defineProperty(slot.audioPlayer, "state", { get: () => ({ status }), configurable: true });
	slot.audioPlayer.play = () => {};
	slot.audioPlayer.stop = () => (stops++, (status = AudioPlayerStatus.Idle), true);
	const mixer = new PcmCrossfadeMixer();
	mixer.setHoldOpen(true);
	slot.mixer = mixer;
	const music = new PassThrough();
	mixer.play(music, { id: "A:0" });
	music.write(silence(2));
	slot.mixerSlotId = "A:0";
	slot.activeTrack = T("A");
	slot.activeResource = { ended: false, volume: { volume: 1, setVolume() {} } };
	const reader = setInterval(() => mixer.destroyed || mixer.read(3840), 20);
	const queue = manager.controllers.queue.ensure("g1");
	queue.currentTrack = T("A");
	queue.tracks = [T("B")];
	manager.bus.reg("play.start", (c) => c.stop(), { stage: "before" }); // the next track never gets ready
	const speech = new PassThrough();
	manager.bus.try(
		"tts.play",
		{ playerId: "g1", text: "hi", stream: { stream: speech, streamType: StreamType.Raw } },
		{ playerId: "g1" },
	);
	speech.write(silence(2));
	await sleep(100);
	const speaking = () => !mixer.destroyed && mixer.activeSlots().some((id) => id.startsWith("tts:"));
	assert.equal(speaking(), true);
	const close = async () => {
		clearInterval(reader);
		await manager.destroy();
	};
	return { manager, player, slot, speech, speaking, stops: () => stops, close };
}

for (const [label, act] of [
	["skip()", (t) => t.player.skip()],
	["previous()", (t) => (t.manager.bus.reg("queue.previous", () => T("Z"), { priority: -10 }), t.player.previous())],
]) {
	test(`${label} keeps the mixed speech and stops the player only after it ends`, async () => {
		const t = await mixing();
		try {
			await act(t);
			await sleep(800);
			assert.equal(t.speaking(), true, "still speaking after the skip fade is over");
			assert.equal(t.stops(), 0);
			t.speech.end();
			await waitUntil(() => !t.speaking() && t.stops() === 1, 5000);
			assert.equal(t.speaking(), false);
			assert.equal(t.stops(), 1);
		} finally {
			await t.close();
		}
	});
}

for (const [label, act] of [
	["stop()", (t) => t.player.stop()],
	["destroy()", (t) => t.player.destroy()],
]) {
	test(`${label} cuts the mixed speech`, async () => {
		const t = await mixing();
		try {
			await act(t);
			await sleep(100);
			assert.equal(t.speaking(), false);
		} finally {
			await t.close();
		}
	});
}

for (const [label, act] of [
	["stop()", (p) => p.stop()],
	["destroy()", (p) => p.destroy()],
]) {
	test(`play() of TTS returns at once, later requests queue up, ${label} cancels them`, async () => {
		const manager = new PlayerManager();
		const player = await manager.create("g1");
		try {
			const ttsTrack = (n) => ({ id: "tts-" + n, title: n, url: "tts://" + n, source: "tts" });
			manager.bus.reg("search.resolve", (c) => ({ tracks: [c.input.query === "song" ? T("song") : ttsTrack(c.input.query)] }), {
				stage: "before",
			});
			manager.bus.reg("stream.get", () => ({ stream: new PassThrough(), streamType: StreamType.Raw }), { priority: 1000 });
			const musicStarted = [];
			manager.bus.reg("play.start", (c) => (musicStarted.push(c.input.track.id), c.stop()), { stage: "before" });
			const events = [];
			manager.bus.on("tts.started", (p) => events.push("start:" + p.track.title));
			manager.bus.on("tts.ended", (p) => events.push("end:" + p.track.title));

			await player.play("one");
			await player.play("two");
			await player.play("song");
			await sleep(100);
			assert.deepEqual(events, ["start:one"], "two waits for one");
			assert.deepEqual(musicStarted, ["song"], "music is not held back");

			await act(player);
			await sleep(200);
			assert.deepEqual(
				events.filter((e) => e.startsWith("start")),
				["start:one"],
				"the queued one never starts",
			);
		} finally {
			await manager.destroy();
		}
	});
}

function findFfmpeg() {
	const candidates = [];
	try {
		candidates.push(require("../ziplayer/node_modules/ffmpeg-static"));
	} catch {}
	candidates.push("ffmpeg");
	return candidates.find((bin) => {
		try {
			execFileSync(bin, ["-version"], { stdio: "ignore" });
			return true;
		} catch {
			return false;
		}
	});
}

function wav(seconds) {
	const data = silence(seconds);
	const h = Buffer.alloc(44);
	h.write("RIFF", 0);
	h.writeUInt32LE(36 + data.length, 4);
	h.write("WAVEfmt ", 8);
	h.writeUInt32LE(16, 16);
	h.writeUInt16LE(1, 20);
	h.writeUInt16LE(2, 22);
	h.writeUInt32LE(48000, 24);
	h.writeUInt32LE(192000, 28);
	h.writeUInt16LE(4, 32);
	h.writeUInt16LE(16, 34);
	h.write("data", 36);
	h.writeUInt32LE(data.length, 40);
	return Buffer.concat([h, data]);
}

const ffmpeg = findFfmpeg();

test("the TTS decoder survives the next track's FFmpeg filter", { skip: !ffmpeg && "no ffmpeg" }, async () => {
	const manager = new PlayerManager();
	const player = await manager.create("g1", { ffmpegPath: ffmpeg, tts: { mode: "priority" } });
	try {
		const source = (id) => {
			const stream = new PassThrough();
			stream.end(wav(10));
			return { stream, streamType: StreamType.Arbitrary, track: T(id) };
		};
		const speech = await manager.controllers.stream.toPcm("g1", source("tts"));
		await sleep(200);
		const next = await manager.bus.value(
			"stream.filter",
			{ playerId: "g1", player: player.handle(), track: T("B"), stream: source("B") },
			{ playerId: "g1" },
		);
		let bytes = 0;
		await new Promise((resolve) => {
			speech.stream.on("data", (chunk) => (bytes += chunk.length));
			speech.stream.once("close", resolve);
			speech.stream.once("end", resolve);
		});
		assert.equal(bytes, 192000 * 10);
		await next.destroy();
	} finally {
		await manager.destroy();
	}
});

test("conn.subscribe does not take the connection away from TTS", async () => {
	const manager = new PlayerManager();
	await manager.create("g1");
	try {
		const conn = manager.controllers.connections.get("g1");
		const subscribed = [];
		conn.discord = { subscribe: (p) => (subscribed.push(p), {}), destroy() {}, state: { status: "ready" } };
		const speechPlayer = { name: "tts" };
		conn.speechPlayer = speechPlayer;
		conn.discordSub = null; // as after a channel move
		await manager.bus.exec("conn.subscribe", { playerId: "g1" }, { playerId: "g1" });
		assert.deepEqual(subscribed, [speechPlayer]);
		conn.discord = null;
	} finally {
		await manager.destroy();
	}
});

test("changing the volume writes nothing to the console", async () => {
	const t = await mixing();
	const original = console.log;
	let writes = 0;
	console.log = () => writes++;
	try {
		t.slot.mixer.destroy();
		t.slot.mixer = null;
		t.player.setVolume(10);
		await sleep(500);
		assert.equal(writes, 0);
	} finally {
		console.log = original;
		await t.close();
	}
});
