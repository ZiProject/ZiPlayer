const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { AudioPlayerStatus, StreamType } = require("@discordjs/voice");

const { PcmCrossfadeMixer } = require("../ziplayer/dist/index.js");
const { Bus } = require("../ziplayer/dist/bus/index.js");
const { FlowRegistry, registerDefaultFlows } = require("../ziplayer/dist/flows/index.js");
const { createControllers } = require("../ziplayer/dist/controllers/index.js");

function makeConstPcm(sampleValue, frames = 5) {
	const frameBytes = 3840; // 20ms @ 48kHz stereo s16le
	const buf = Buffer.alloc(frameBytes * frames);
	for (let i = 0; i < buf.length; i += 2) {
		buf.writeInt16LE(sampleValue, i);
	}
	return buf;
}

test("PcmCrossfadeMixer: setSlotGain ducks and restores slot without removing it", async () => {
	const mixer = new PcmCrossfadeMixer({ masterGain: 1, curve: "linear", underrunSilenceMs: 0 });
	const src = new PassThrough();
	const frames = [];
	const nextFrame = () =>
		new Promise((resolve) => {
			if (frames.length > 0) return resolve(frames.shift());
			mixer.once("data", () => resolve(frames.shift()));
		});
	mixer.on("data", (chunk) => frames.push(chunk));

	mixer.play(src, { id: "music:1", gain: 1 });
	src.write(makeConstPcm(1000, 1));
	const f1 = await nextFrame();

	assert.equal(mixer.setSlotGain("music:1", 0.2, 0), true);
	src.write(makeConstPcm(1000, 1));
	const f2 = await nextFrame();

	assert.equal(mixer.setSlotGain("music:1", 1, 0), true);
	src.write(makeConstPcm(1000, 1));
	const f3 = await nextFrame();
	assert.equal(mixer.setSlotGain("missing", 0.5, 0), false);
	src.end();

	assert.equal(f1.readInt16LE(0), 1000);
	assert.equal(f2.readInt16LE(0), 200);
	assert.equal(f3.readInt16LE(0), 1000);
	mixer.destroy();
});

test("PcmCrossfadeMixer: crossfadeTo exclude keeps TTS slot active", () => {
	const mixer = new PcmCrossfadeMixer({ underrunSilenceMs: 0 });
	const m1 = new PassThrough();
	const m2 = new PassThrough();
	const tts = new PassThrough();

	mixer.play(m1, { id: "track:1", gain: 1 });
	mixer.play(tts, { id: "tts:1", gain: 1 });
	mixer.crossfadeTo(m2, {
		id: "track:2",
		ms: 0,
		gain: 0.2,
		exclude: (id) => id.startsWith("tts:"),
	});

	assert.deepEqual(mixer.activeSlots().sort(), ["track:2", "tts:1"]);
	mixer.destroy();
});

test("TTSController priority mode: ducks music in mixer, preserves TTS across track change, and restores", async () => {
	const bus = new Bus();
	const controllers = createControllers(bus);
	const playerId = "guild-tts-priority";
	let resource;
	try {
		const playerHandle = {
			id: playerId,
			options: {
				tts: {
					mode: "priority",
					backgroundVolume: 20,
					FadeMs: 0,
				},
			},
		};
		controllers.audio.playerResolver = () => playerHandle;
		bus.emit(playerId, "player.created", { options: playerHandle.options }, "test");

		const audioSlot = controllers.audio.ensure(playerId);
		audioSlot.audioPlayer.play = () => {};

		const musicSrc = new PassThrough();
		const track1 = {
			id: "t1",
			title: "Music 1",
			url: "https://example.com/1",
			duration: 60000,
			requestedBy: "u1",
			source: "test",
		};
		const stream1 = { stream: musicSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track: track1 };

		resource = await bus.value(
			"resource.create",
			{ playerId, player: playerHandle, track: track1, stream: stream1 },
			{ playerId, source: "test" },
		);
		await bus.exec(
			"audio.play",
			{ playerId, player: playerHandle, track: track1, resource, stream: stream1, pcmStream: musicSrc },
			{ playerId, source: "test" },
		);

		Object.defineProperty(audioSlot.audioPlayer, "state", {
			configurable: true,
			get: () => ({ status: AudioPlayerStatus.Playing, resource }),
		});
		audioSlot.mixer.on("data", () => {});
		musicSrc.write(makeConstPcm(1000, 10));

		const events = [];
		bus.on("tts.started", () => events.push("tts.started"));
		bus.on("tts.ended", () => events.push("tts.ended"));

		const ttsSrc = new PassThrough();
		const ttsTrack = { id: "tts-1", title: "Hello", url: "tts://hello", duration: 0, requestedBy: "tts", source: "tts" };
		const ttsPromise = bus.exec(
			"tts.play",
			{
				playerId,
				text: "Hello",
				track: ttsTrack,
				stream: { stream: ttsSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track: ttsTrack },
			},
			{ playerId, source: "test" },
		);

		await new Promise((r) => setTimeout(r, 30));
		assert.equal(audioSlot.duckFactor, 0.2);
		assert.equal(audioSlot.audioPlayer.state.status, AudioPlayerStatus.Playing);
		assert.ok(audioSlot.mixer.activeSlots().some((id) => id.startsWith("tts:")));

		// Starting a second music track while TTS is active must keep the TTS slot alive.
		const musicSrc2 = new PassThrough();
		const track2 = {
			id: "t2",
			title: "Music 2",
			url: "https://example.com/2",
			duration: 60000,
			requestedBy: "u1",
			source: "test",
		};
		const stream2 = { stream: musicSrc2, streamType: StreamType.Raw, inputType: StreamType.Raw, track: track2 };
		await bus.exec(
			"audio.play",
			{ playerId, player: playerHandle, track: track2, resource, stream: stream2, pcmStream: musicSrc2 },
			{ playerId, source: "test" },
		);
		assert.ok(audioSlot.mixer.activeSlots().some((id) => id.startsWith("tts:")));
		assert.ok(audioSlot.mixer.activeSlots().some((id) => id.startsWith("t2:")));

		musicSrc2.write(makeConstPcm(1000, 10));
		ttsSrc.write(makeConstPcm(500, 2));
		ttsSrc.end();

		const ok = await ttsPromise;
		assert.deepEqual(ok, [true]);
		assert.equal(audioSlot.duckFactor, 1);
		assert.deepEqual(events, ["tts.started", "tts.ended"]);
	} finally {
		resource?.playStream?.destroy?.();
		controllers.detachPlayer(playerId);
		controllers.dispose();
		bus.dispose();
	}
});

test("TTSController priority mode: tts.stop removes TTS slot and restores duckFactor", async () => {
	const bus = new Bus();
	const controllers = createControllers(bus);
	const playerId = "guild-tts-stop";
	let resource;
	try {
		const playerHandle = {
			id: playerId,
			options: { tts: { mode: "priority", backgroundVolume: 25, FadeMs: 0 } },
		};
		controllers.audio.playerResolver = () => playerHandle;
		bus.emit(playerId, "player.created", { options: playerHandle.options }, "test");

		const audioSlot = controllers.audio.ensure(playerId);
		audioSlot.audioPlayer.play = () => {};

		const musicSrc = new PassThrough();
		const track = { id: "t1", title: "Music", url: "https://example.com/1", duration: 60000, requestedBy: "u1", source: "test" };
		const stream = { stream: musicSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track };
		resource = await bus.value(
			"resource.create",
			{ playerId, player: playerHandle, track, stream },
			{ playerId, source: "test" },
		);
		await bus.exec(
			"audio.play",
			{ playerId, player: playerHandle, track, resource, stream, pcmStream: musicSrc },
			{ playerId, source: "test" },
		);

		Object.defineProperty(audioSlot.audioPlayer, "state", {
			configurable: true,
			get: () => ({ status: AudioPlayerStatus.Playing, resource }),
		});
		audioSlot.mixer.on("data", () => {});

		const ttsSrc = new PassThrough();
		const ttsTrack = { id: "tts-2", title: "Stop me", url: "tts://stop", duration: 0, requestedBy: "tts", source: "tts" };
		const ttsPromise = bus.exec(
			"tts.play",
			{
				playerId,
				text: "Stop me",
				track: ttsTrack,
				stream: { stream: ttsSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track: ttsTrack },
			},
			{ playerId, source: "test" },
		);

		await new Promise((r) => setTimeout(r, 30));
		assert.equal(audioSlot.duckFactor, 0.25);

		await bus.exec("tts.stop", { playerId }, { playerId, source: "test" });
		await ttsPromise;
		assert.equal(audioSlot.duckFactor, 1);
		assert.equal(
			audioSlot.mixer.activeSlots().some((id) => id.startsWith("tts:")),
			false,
		);
	} finally {
		resource?.playStream?.destroy?.();
		controllers.detachPlayer(playerId);
		controllers.dispose();
		bus.dispose();
	}
});

test("play.request respects tts.interrupt: true (default) vs false (queued)", async () => {
	const bus = new Bus();
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);

	const calls = [];
	bus.register("test", "input.normalize", (ctx) => {
		calls.push("input.normalize");
		return ctx.input;
	});
	bus.register("test", "search.resolve", (ctx) => {
		calls.push("search.resolve");
		const track = {
			id: "tts-123",
			title: "TTS (vi): hello",
			url: "tts://hello",
			duration: 2,
			source: "tts",
			metadata: { tts: { text: "hello", lang: "vi", slow: false } },
		};
		ctx.input.track = track;
		ctx.input.tracks = [track];
		return { tracks: [track] };
	});
	bus.register("test", "queue.add", () => {
		calls.push("queue.add");
		return true;
	});
	bus.register("test", "tts.enqueue", (ctx) => {
		calls.push(`tts.play:${ctx.input?.text}`);
		return true;
	});

	await flows.run(
		"play.request",
		{ playerId: "p1", query: "tts:hello", player: { id: "p1", options: {} } },
		{ playerId: "p1", source: "test" },
	);
	assert.deepEqual(calls, ["input.normalize", "search.resolve", "tts.play:hello"]);

	calls.length = 0;
	await flows.run(
		"play.request",
		{ playerId: "p1", query: "tts:hello", player: { id: "p1", options: { tts: { interrupt: false, mode: "priority" } } } },
		{ playerId: "p1", source: "test" },
	);
	assert.deepEqual(calls, ["input.normalize", "search.resolve", "queue.add"]);
	bus.dispose();
});

test("PcmCrossfadeMixer: ready music slot keeps flowing while a newly added slot is still buffering", async () => {
	const mixer = new PcmCrossfadeMixer({ masterGain: 1, underrunSilenceMs: 0 });
	const music = new PassThrough();
	const tts = new PassThrough();
	const frames = [];
	mixer.on("data", (chunk) => frames.push(chunk));

	mixer.play(music, { id: "music:1", gain: 1 });
	mixer.play(tts, { id: "tts:1", gain: 1 }); // 0 bytes buffered yet
	music.write(makeConstPcm(1000, 2));

	await new Promise((r) => setTimeout(r, 20));
	assert.equal(frames.length, 2);
	assert.equal(frames[0].readInt16LE(0), 1000);
	assert.equal(frames[1].readInt16LE(0), 1000);

	tts.write(makeConstPcm(500, 1));
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(frames.length, 3);
	assert.equal(frames[2].readInt16LE(0), 500);

	music.end();
	tts.end();
	mixer.destroy();
});

test("TTSController priority mode: destroying mixer resolves tts.play promptly and emits tts.ended", async () => {
	const bus = new Bus();
	const controllers = createControllers(bus);
	const playerId = "guild-tts-mixer-destroy";
	let resource;
	try {
		const playerHandle = {
			id: playerId,
			options: { tts: { mode: "priority", backgroundVolume: 20, fadeMs: 0 } },
		};
		controllers.audio.playerResolver = () => playerHandle;
		bus.emit(playerId, "player.created", { options: playerHandle.options }, "test");

		const audioSlot = controllers.audio.ensure(playerId);
		audioSlot.audioPlayer.play = () => {};

		const musicSrc = new PassThrough();
		const track = { id: "t1", title: "Music", url: "https://example.com/1", duration: 60000, source: "test" };
		const stream = { stream: musicSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track };

		resource = await bus.value(
			"resource.create",
			{ playerId, player: playerHandle, track, stream },
			{ playerId, source: "test" },
		);
		await bus.exec(
			"audio.play",
			{ playerId, player: playerHandle, track, resource, stream, pcmStream: musicSrc },
			{ playerId, source: "test" },
		);

		Object.defineProperty(audioSlot.audioPlayer, "state", {
			configurable: true,
			get: () => ({ status: AudioPlayerStatus.Playing, resource }),
		});
		audioSlot.mixer.on("data", () => {});
		musicSrc.write(makeConstPcm(1000, 4));

		const events = [];
		bus.on("tts.started", () => events.push("tts.started"));
		bus.on("tts.ended", () => events.push("tts.ended"));

		const ttsSrc = new PassThrough();
		const ttsTrack = { id: "tts-1", title: "Hello", url: "tts://hello", duration: 0, source: "tts" };
		const ttsPromise = bus.exec(
			"tts.play",
			{
				playerId,
				text: "Hello",
				track: ttsTrack,
				stream: { stream: ttsSrc, streamType: StreamType.Raw, inputType: StreamType.Raw, track: ttsTrack },
			},
			{ playerId, source: "test" },
		);

		await new Promise((r) => setTimeout(r, 30));
		assert.deepEqual(events, ["tts.started"]);

		// Simulate AudioController.destroyMixer when audioPlayer transitions to Idle.
		controllers.audio.destroyMixer(audioSlot);

		const settled = await Promise.race([ttsPromise.then(() => true), new Promise((r) => setTimeout(() => r(false), 500))]);
		assert.equal(settled, true, "tts.play should resolve immediately when mixer is destroyed");
		assert.deepEqual(events, ["tts.started", "tts.ended"]);
		assert.equal(audioSlot.duckFactor, 1);
	} finally {
		resource?.playStream?.destroy?.();
		controllers.detachPlayer(playerId);
		controllers.dispose();
		bus.dispose();
	}
});
