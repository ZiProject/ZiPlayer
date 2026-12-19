const test = require("node:test");
const assert = require("node:assert/strict");

// Load the class without running its constructor-heavy init. We'll use the prototype directly.
const { YouTubePlugin } = require("../../plugins/dist");

test("YouTube canHandle and validate basic cases", () => {
	const yt = Object.create(YouTubePlugin.prototype);

	// URLs
	assert.equal(yt.validate("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
	assert.equal(yt.validate("https://m.youtube.com/watch?v=nZIcLDZQW6E&list=PLFG6Cn0qQdxs&pp=8AUB0gcJCZEGa94AFGB0"), true);
	assert.equal(yt.validate("https://www.youtube.com/live/rFZHOHl-L8A"), true);
	assert.equal(yt.validate("https://youtu.be/dQw4w9WgXcQ"), true);
	assert.equal(yt.validate("https://example.com/watch?v=123"), false);
	assert.equal(yt.canHandle("https://m.youtube.com/watch?v=nZIcLDZQW6E&list=PLFG6Cn0qQdxs&pp=8AUB0gcJCZEGa94AFGB0"), true);
	assert.equal(yt.canHandle("https://www.youtube.com/live/rFZHOHl-L8A"), true);

	// extractVideoId
	assert.equal(yt.extractVideoId("https://m.youtube.com/watch?v=nZIcLDZQW6E&list=PLFG6Cn0qQdxs"), "nZIcLDZQW6E");
	assert.equal(yt.extractVideoId("https://www.youtube.com/live/rFZHOHl-L8A"), "rFZHOHl-L8A");
	assert.equal(yt.extractVideoId("https://www.youtube.com/live/rFZHOHl-L8A?si=test"), "rFZHOHl-L8A");
	assert.equal(yt.extractVideoId("https://www.youtube.com/shorts/abc123def45/"), "abc123def45");
	assert.equal(yt.extractVideoId("https://www.youtube.com/embed/abc123def45"), "abc123def45");
	assert.equal(yt.extractVideoId("https://youtu.be/abc123def45"), "abc123def45");

	// Avoid handling tts/spotify/soundcloud text
	assert.equal(yt.canHandle("tts:hi"), false);
	assert.equal(yt.canHandle("spotify:track:123"), false);
	assert.equal(yt.canHandle("https://soundcloud.com/foo/bar"), false);

	// Generic text is handled (search) by YouTube
	assert.equal(yt.canHandle("never gonna give you up"), true);
});

test("YouTube stream source order respects preferYoutubei", async () => {
	const track = { id: "video-id", title: "Test track" };
	const youtubeiResult = { stream: "youtubei-stream", type: "arbitrary" };
	const sabrResult = { stream: "sabr-stream", type: "arbitrary" };
	const createHarness = (options = {}) => {
		const plugin = Object.create(YouTubePlugin.prototype);
		plugin.options = options;
		plugin.ready = Promise.resolve();
		plugin.debug = () => {};
		plugin.extractVideoId = () => track.id;
		return plugin;
	};

	const defaultPlugin = createHarness();
	const defaultAttempts = [];
	defaultPlugin.downloadWithSabr = async () => {
		defaultAttempts.push("sabr");
		return sabrResult;
	};
	defaultPlugin.downloadWithYoutubei = async () => {
		defaultAttempts.push("youtubei");
		return youtubeiResult;
	};
	assert.equal(await defaultPlugin.getStream(track), sabrResult);
	assert.deepEqual(defaultAttempts, ["sabr"]);

	const preferredPlugin = createHarness({ preferYoutubei: true });
	const preferredAttempts = [];
	preferredPlugin.downloadWithSabr = async () => {
		preferredAttempts.push("sabr");
		return sabrResult;
	};
	preferredPlugin.downloadWithYoutubei = async () => {
		preferredAttempts.push("youtubei");
		return youtubeiResult;
	};
	assert.equal(await preferredPlugin.getStream(track), youtubeiResult);
	assert.deepEqual(preferredAttempts, ["youtubei"]);

	// Live streams must always prioritize SABR even if preferYoutubei is enabled
	const liveTrack = { id: "live-id", title: "Live radio", duration: 0, isLive: true };
	const liveAttempts = [];
	preferredPlugin.extractVideoId = () => liveTrack.id;
	preferredPlugin.downloadWithSabr = async () => {
		liveAttempts.push("sabr");
		return sabrResult;
	};
	preferredPlugin.downloadWithYoutubei = async () => {
		liveAttempts.push("youtubei");
		return youtubeiResult;
	};
	assert.equal(await preferredPlugin.getStream(liveTrack), sabrResult);
	assert.deepEqual(liveAttempts, ["sabr"]);
});

test("YouTube downloadFullStream is enabled by default and downloads full non-live stream before returning", async () => {
	const { Readable } = require("node:stream");

	const createHarness = (options = {}) => {
		const plugin = Object.create(YouTubePlugin.prototype);
		plugin.options = options;
		plugin.ready = Promise.resolve();
		plugin.debug = () => {};
		plugin.extractVideoId = (url) => url;
		return plugin;
	};

	const readAll = async (stream) => {
		const chunks = [];
		for await (const chunk of stream) {
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		}
		return Buffer.concat(chunks);
	};

	const track = { id: "video-full", title: "Full stream track" };

	// 1. Default enabled: downloads the entire stream before returning and wraps recreate()
	const defaultPlugin = createHarness();
	let pushedFinalChunk = false;
	let sourceDestroyedAfterDrain = false;
	const chunk1 = Buffer.from("part1-");
	const chunk2 = Buffer.from("part2-");
	const chunk3 = Buffer.from("part3");
	defaultPlugin.downloadWithSabr = async () => {
		const source = new Readable({ read() {} });
		source.on("close", () => {
			sourceDestroyedAfterDrain = true;
		});
		setTimeout(() => source.push(chunk1), 5);
		setTimeout(() => source.push(chunk2), 10);
		setTimeout(() => {
			pushedFinalChunk = true;
			source.push(chunk3);
			source.push(null);
		}, 25);

		return {
			stream: source,
			type: "arbitrary",
			position: 0,
			recreate: async (pos) =>
				new Readable({
					read() {
						this.push(Buffer.from(`seek-${pos}`));
						this.push(null);
					},
				}),
		};
	};

	const streamInfo = await defaultPlugin.getStream(track);
	// Must have finished downloading ALL chunks before getStream() returned!
	assert.equal(pushedFinalChunk, true);
	assert.equal(sourceDestroyedAfterDrain, true);
	assert.equal(streamInfo.stream.readableObjectMode, false);
	assert.deepEqual(await readAll(streamInfo.stream), Buffer.concat([chunk1, chunk2, chunk3]));

	const recreatedStream = await streamInfo.recreate(1234);
	assert.equal(recreatedStream.readableObjectMode, false);
	assert.deepEqual(await readAll(recreatedStream), Buffer.from("seek-1234"));

	// 2. Opt-out with downloadFullStream: false returns raw upstream stream directly
	const rawPlugin = createHarness({ downloadFullStream: false });
	const rawSource = new Readable({ read() {} });
	rawPlugin.downloadWithSabr = async () => ({
		stream: rawSource,
		type: "arbitrary",
	});
	const rawInfo = await rawPlugin.getStream(track);
	assert.equal(rawInfo.stream, rawSource);
	rawSource.destroy();

	// 3. Falls back to next download method if upstream closes prematurely before ending
	const fallbackPlugin = createHarness();
	fallbackPlugin.downloadWithSabr = async () => ({
		stream: new Readable({
			read() {
				this.push(Buffer.from("partial"));
				this.destroy();
			},
		}),
		type: "arbitrary",
	});
	fallbackPlugin.downloadWithYoutubei = async () => ({
		stream: Readable.from([Buffer.from("fallback-ok")], { objectMode: false }),
		type: "arbitrary",
	});

	const fallbackInfo = await fallbackPlugin.getStream(track);
	assert.deepEqual(await readAll(fallbackInfo.stream), Buffer.from("fallback-ok"));

	// 4. Skips full download for live tracks
	const livePlugin = createHarness();
	const liveTrack = { id: "live-full", title: "Live stream", duration: 0, isLive: true };
	const liveSource = new Readable({ read() {} });
	livePlugin.downloadWithSabr = async () => ({
		stream: liveSource,
		type: "arbitrary",
	});

	const liveInfo = await livePlugin.getStream(liveTrack);
	assert.equal(liveInfo.stream, liveSource);
	liveSource.destroy();

	// 5. Aborting signal during download rejects and destroys upstream stream
	const abortPlugin = createHarness();
	const ac = new AbortController();
	let upstreamDestroyed = false;
	abortPlugin.downloadWithSabr = async () => {
		const slowStream = new Readable({ read() {} });
		slowStream.on("close", () => {
			upstreamDestroyed = true;
		});
		return { stream: slowStream, type: "arbitrary" };
	};

	setTimeout(() => ac.abort(new Error("cancelled")), 20);
	await assert.rejects(() => abortPlugin.getStream(track, ac.signal), /cancelled/);
	assert.equal(upstreamDestroyed, true);

	// 6. Resumes seamlessly when upstream closes prematurely and resumeFrom hint is present
	const resumePlugin = createHarness();
	resumePlugin.streamResumeHints = new WeakMap();
	const resumeOffsets = [];
	resumePlugin.downloadWithSabr = async () => {
		const part1 = new Readable({ read() {} });
		resumePlugin.streamResumeHints.set(part1, {
			expectedLength: 11,
			resumeFrom: async (offsetBytes) => {
				resumeOffsets.push(offsetBytes);
				return Readable.from([Buffer.from("part2")], { objectMode: false });
			},
		});
		setTimeout(() => {
			part1.push(Buffer.from("part1-"));
			part1.destroy();
		}, 5);
		return {
			stream: part1,
			type: "arbitrary",
			metadata: { contentLength: 11 },
		};
	};

	const resumedInfo = await resumePlugin.getStream(track);
	assert.deepEqual(await readAll(resumedInfo.stream), Buffer.from("part1-part2"));
	assert.deepEqual(resumeOffsets, [6]);
});
