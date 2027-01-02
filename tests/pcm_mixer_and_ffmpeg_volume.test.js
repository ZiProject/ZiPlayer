const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough, Readable } = require("node:stream");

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

function collectStream(stream) {
	const chunks = [];
	return new Promise((resolve, reject) => {
		stream.on("data", (c) => chunks.push(c));
		stream.on("end", () => resolve(Buffer.concat(chunks)));
		stream.on("error", reject);
	});
}

test("PcmCrossfadeMixer: handles odd-byte chunks without sample desync", async () => {
	const mixer = new PcmCrossfadeMixer({ masterGain: 1, underrunSilenceMs: 0 });
	const raw = makeConstPcm(1000, 3); // 3 * 3840 = 11520 bytes
	const src = new PassThrough();

	const done = collectStream(mixer);
	mixer.play(src, { id: "odd-test" });

	// Push chunks with odd lengths (e.g. 101, 555, etc.)
	let offset = 0;
	const sizes = [101, 555, 3183, 1999, 5682];
	for (const sz of sizes) {
		src.write(raw.subarray(offset, offset + sz));
		offset += sz;
	}
	src.end();

	const out = await done;
	assert.equal(out.length, raw.length);
	for (let i = 0; i < out.length; i += 2) {
		assert.equal(out.readInt16LE(i), 1000, `sample mismatch at byte ${i}`);
	}
});

test("PcmCrossfadeMixer: crossfadeTo overlaps two slots with per-slot gain", async () => {
	const mixer = new PcmCrossfadeMixer({ masterGain: 1, curve: "linear", underrunSilenceMs: 0 });
	const srcA = new PassThrough();
	const srcB = new PassThrough();
	const events = [];
	mixer.on("slotEnd", (ev) => events.push(ev));

	const done = collectStream(mixer);
	mixer.play(srcA, { id: "a:1", gain: 1 });
	srcA.write(makeConstPcm(2000, 2));

	// Crossfade over 40ms (2 frames)
	mixer.crossfadeTo(srcB, { id: "b:2", ms: 40, gain: 0.5 });
	srcA.write(makeConstPcm(2000, 3));
	srcB.write(makeConstPcm(2000, 4));
	srcA.end();
	srcB.end();

	const out = await done;
	assert.ok(out.length >= 3840 * 4);
	const evA = events.find((e) => e.id === "a:1");
	const evB = events.find((e) => e.id === "b:2");
	assert.equal(evA?.reason, "faded");
	assert.equal(evB?.reason, "ended");
});

test("PcmCrossfadeMixer: crossfadeTo with ms=0 removes all active slots safely", async () => {
	const mixer = new PcmCrossfadeMixer({ underrunSilenceMs: 0 });
	const s1 = new PassThrough();
	const s2 = new PassThrough();
	const s3 = new PassThrough();
	const ended = [];
	mixer.on("slotEnd", (ev) => ended.push(ev));

	mixer.play(s1, { id: "s1" });
	mixer.play(s2, { id: "s2" });
	mixer.crossfadeTo(s3, { id: "s3", ms: 0 });

	assert.deepEqual(mixer.activeSlots(), ["s3"]);
	assert.deepEqual(
		ended.map((e) => [e.id, e.reason]),
		[
			["s1", "removed"],
			["s2", "removed"],
		],
	);
	mixer.destroy();
});

test("FFmpeg filter path outputs Opus and the resource uses inlineVolume, so volume changes are immediate", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const c = createControllers(bus);
	const id = "ffmpeg-vol";
	c.audio.ensure(id, { volume: 80 });
	await bus.exec("filter.set", { playerId: id, filters: ["bassboost"] }, { playerId: id });

	// Feed valid WAV PCM into FFmpeg so it stays alive briefly
	const wavHdr = Buffer.alloc(44);
	wavHdr.write("RIFF", 0);
	wavHdr.writeUInt32LE(36 + 1920000, 4);
	wavHdr.write("WAVEfmt ", 8);
	wavHdr.writeUInt32LE(16, 16);
	wavHdr.writeUInt16LE(1, 20);
	wavHdr.writeUInt16LE(2, 22);
	wavHdr.writeUInt32LE(48000, 24);
	wavHdr.writeUInt32LE(192000, 28);
	wavHdr.writeUInt16LE(4, 32);
	wavHdr.writeUInt16LE(16, 34);
	wavHdr.write("data", 36);
	wavHdr.writeUInt32LE(1920000, 40);

	const pcmStream = new PassThrough();
	pcmStream.write(wavHdr);
	const silence = Buffer.alloc(3840);
	for (let i = 0; i < 260; i++) pcmStream.write(silence);
	const feed = setInterval(() => {
		if (!pcmStream.destroyed) pcmStream.write(silence);
	}, 20);
	feed.unref();

	try {
		const track = { id: "t1", title: "Test", url: "https://example.com/1", duration: 10_000, source: "mock" };
		const player = { id, options: { extractorTimeout: 5000 }, hasFilters: true, volume: 80 };

		const state = {
			playerId: id,
			player,
			track,
			stream: { stream: pcmStream, streamType: "arbitrary", track },
		};
		await bus.exec("stream.commit", state, { playerId: id });
		const filtered = await bus.value("stream.filter", state, { playerId: id });
		assert.equal(filtered.ffmpegManaged, true);
		assert.equal(filtered.streamType, "ogg/opus");
		assert.equal(
			filtered.setVolume,
			undefined,
			"no gain inside our ffmpeg: it would only be heard after the encoded buffer drained",
		);

		const resource = await bus.value("resource.create", state, { playerId: id });
		assert.ok(resource.volume, "FFmpeg-managed Opus goes through inlineVolume (second ffmpeg) like every other stream");

		await bus.exec("audio.play", state, { playerId: id });
		await new Promise((r) => setTimeout(r, 250));

		assert.equal(c.audio.setVolume(id, 45), true);
		assert.ok(Math.abs(resource.volume.volume - 0.45) < 1e-6, `inline volume is ${resource.volume.volume}`);
		await filtered.destroy?.();
	} finally {
		clearInterval(feed);
		pcmStream.end();
		c.detachPlayer(id);
		c.dispose();
		bus.dispose();
	}
});

test("Normal playback without filters keeps inlineVolume=true", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const c = createControllers(bus);
	const id = "normal-vol";
	c.audio.ensure(id, { volume: 60 });
	const track = { id: "t2", title: "Normal", url: "https://example.com/2", duration: 10_000, source: "mock" };
	const src = new Readable({ read() {} });

	const resource = await bus.value(
		"resource.create",
		{
			playerId: id,
			player: { id, options: {}, hasFilters: false, volume: 60 },
			track,
			stream: { stream: src, streamType: "ogg/opus", track },
		},
		{ playerId: id },
	);
	assert.ok(resource.volume, "Non-FFmpeg resource should keep inlineVolume: true");
	src.destroy();
	c.detachPlayer(id);
	c.dispose();
	bus.dispose();
});

test("Crossfade enabled: stream.filter produces PCM raw and AudioController plays via PcmCrossfadeMixer", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const c = createControllers(bus);
	const id = "cf-player";
	c.audio.ensure(id, { volume: 75 });

	const pcmStream = new PassThrough();
	const track = { id: "t3", title: "CF", url: "https://example.com/3", duration: 10_000, source: "mock" };
	const player = { id, options: { crossfade: { enabled: true, durationMs: 200 } }, hasFilters: false, volume: 75 };
	const state = {
		playerId: id,
		player,
		track,
		stream: { stream: pcmStream, streamType: "raw", ffmpegManaged: true, track },
	};
	await bus.exec("stream.commit", state, { playerId: id });
	const filtered = await bus.value("stream.filter", state, { playerId: id });
	assert.equal(filtered.streamType, "raw");

	const resource = await bus.value("resource.create", state, { playerId: id });
	assert.equal(resource.volume, undefined, "Mixer AudioResource must use inlineVolume: false");
	await bus.exec("audio.play", state, { playerId: id });

	const slot = c.audio.get(id);
	assert.ok(slot.mixer, "PcmCrossfadeMixer must be created on AudioSlot");
	assert.equal(slot.mixer.activeSlots().length, 1);

	pcmStream.end();
	c.detachPlayer(id);
	c.dispose();
	bus.dispose();
});
