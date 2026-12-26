const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough, Readable } = require("node:stream");

const {
	isBlockedIpAddress,
	parseMediaUrl,
	resolveFfmpegExecutable,
	normalizeStreamInfo,
	PlayerManager,
	StreamManager,
} = require("../ziplayer/dist");
const { BasePlugin } = require("../ziplayer/dist/plugins/BasePlugin");

test("URL safety distinguishes domain names from IP literals and blocks private address ranges", () => {
	assert.equal(isBlockedIpAddress("example.com"), false);
	assert.equal(parseMediaUrl("https://example.com/audio.mp3").hostname, "example.com");
	for (const address of [
		"127.0.0.1",
		"10.1.2.3",
		"172.16.1.2",
		"192.168.1.5",
		"169.254.169.254",
		"100.64.1.2",
		"224.0.0.1",
		"::1",
		"fc00::1",
		"fe80::1",
		"ff02::1",
		"::ffff:192.168.1.4",
		"::ffff:c0a8:0104",
		"64:ff9b::a9fe:a9fe",
	]) {
		assert.equal(isBlockedIpAddress(address), true, `${address} should be blocked`);
	}
	for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
		assert.equal(isBlockedIpAddress(address), false, `${address} should be allowed as public IP`);
	}
	assert.throws(() => parseMediaUrl("http://192.168.1.2/private"), /blocked address/i);
	assert.throws(() => parseMediaUrl("file:///etc/passwd"), /http or https/i);
});

test("FFmpeg executable resolution honors explicit path, environment path, bundle, and PATH order without cwd scans", () => {
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ziplayer-ffmpeg-resolution-"));
	const explicit = path.join(temp, "explicit-ffmpeg");
	const environment = path.join(temp, "env-ffmpeg");
	const bundled = path.join(temp, "bundled-ffmpeg");
	for (const candidate of [explicit, environment, bundled]) {
		fs.writeFileSync(candidate, "#!/bin/sh\nexit 0\n");
		fs.chmodSync(candidate, 0o755);
	}
	const previous = process.env.FFMPEG_PATH;
	try {
		process.env.FFMPEG_PATH = environment;
		assert.equal(resolveFfmpegExecutable(explicit, bundled), explicit);
		assert.equal(resolveFfmpegExecutable(undefined, bundled), environment);
		delete process.env.FFMPEG_PATH;
		assert.equal(resolveFfmpegExecutable(undefined, bundled), bundled);
		assert.equal(resolveFfmpegExecutable(undefined, undefined), process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
	} finally {
		if (previous === undefined) delete process.env.FFMPEG_PATH;
		else process.env.FFMPEG_PATH = previous;
		fs.rmSync(temp, { recursive: true, force: true });
	}
});

test("normalizeStreamInfo assigns default destroy hook and invokes custom plugin destroy hook", () => {
	const stream = new Readable({ read() {} });
	let handleDestroyed = false;
	const handle = {
		play: async () => {},
		stop: async () => {},
		pause: async () => {},
		resume: async () => {},
		seek: async () => {},
		destroy: async () => {
			handleDestroyed = true;
		},
	};
	const info = normalizeStreamInfo({ title: "Test Track", url: "https://example.com" }, { stream, handle });
	assert.equal(typeof info.destroy, "function");
	assert.equal(info.streamType, "arbitrary");
	info.destroy();
	assert.equal(stream.destroyed, true);
	assert.equal(handleDestroyed, true);

	let customDestroyCalled = false;
	const stream2 = new Readable({ read() {} });
	const info2 = normalizeStreamInfo(
		{ title: "Test Track 2", url: "https://example.com" },
		{
			stream: stream2,
			destroy: () => {
				customDestroyCalled = true;
			},
		},
	);
	info2.destroy();
	assert.equal(customDestroyCalled, true);
	assert.equal(stream2.destroyed, true);
});

test("saveVideo forwards signal and executes destroy hook when stream is aborted", async (t) => {
	let destroyCalled = false;
	const stream = new Readable({ read() {} });

	class VideoPlugin extends BasePlugin {
		constructor() {
			super();
			this.name = "video-test";
		}
		canHandle(q) {
			return typeof q === "string" && q.includes("video-test");
		}
		async getVideo() {
			return {
				stream,
				type: "arbitrary",
				destroy: () => {
					destroyCalled = true;
				},
			};
		}
	}

	const manager = new PlayerManager({ autoCreatePlayer: true, plugins: [new VideoPlugin()] });
	const player = await manager.create("save-video-abort-test");
	t.after(() => player.destroy());

	const controller = new AbortController();
	const saveStream = await player.saveVideo(
		{ title: "Video Track", url: "https://video-test/123", source: "video-test" },
		{ signal: controller.signal },
	);

	assert.ok(saveStream);
	assert.equal(typeof saveStream.destroyStream, "function");

	controller.abort();
	assert.equal(destroyCalled, true);
	assert.equal(stream.destroyed, true);
});

const managedTrack = { id: "active-stream", title: "Active stream", source: "test" };

test("StreamManager keeps active streams, expires stale paused streams, and counts flowing bytes", async () => {
	const manager = new StreamManager({ streamTimeout: 10, cleanupInterval: 0 });
	const active = new PassThrough();
	const activeId = manager.registerStream(active, managedTrack);
	manager.streams.get(activeId).lastAccessed = Date.now() - 1000;
	manager.cleanupExpiredStreams();
	assert.equal(manager.streams.has(activeId), true);
	assert.equal(active.destroyed, false);

	const paused = new PassThrough();
	const pausedId = manager.registerStream(paused, managedTrack);
	const pausedEntry = manager.streams.get(pausedId);
	pausedEntry.status = "paused";
	pausedEntry.lastAccessed = Date.now() - 1000;
	manager.cleanupExpiredStreams();
	assert.equal(manager.streams.has(pausedId), false);
	assert.equal(paused.destroyed, true);

	const flowing = new PassThrough();
	const flowingId = manager.registerStream(flowing, managedTrack);
	const managed = manager.streams.get(flowingId);
	const destination = new PassThrough();
	flowing.pipe(destination);
	const finished = new Promise((resolve) => destination.once("finish", resolve));
	flowing.end(Buffer.from("audio"));
	await finished;
	assert.equal(managed.byteCount, 5);
	manager.dispose();
});
