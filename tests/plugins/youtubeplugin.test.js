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

test("YouTube getRelatedTracks uses YTMUSIC getUpNext and excludes seed/history", async () => {
	const plugin = Object.create(YouTubePlugin.prototype);
	plugin.options = {};
	plugin.ready = Promise.resolve();
	plugin.debug = () => {};
	plugin.client = {
		music: {
			getUpNext: async () => ({
				contents: [
					{
						video_id: "seed1234567",
						title: { text: "Seed Song" },
						duration: { seconds: 180 },
						author: "Artist A",
						thumbnail: [{ url: "https://i.ytimg.com/vi/seed1234567/hqdefault.jpg" }],
					},
					{
						video_id: "hist1234567",
						title: { text: "History Song" },
						duration: { seconds: 200 },
						author: "Artist B",
						thumbnail: [{ url: "https://i.ytimg.com/vi/hist1234567/hqdefault.jpg" }],
					},
					{
						video_id: "next1234567",
						title: { text: "Related Music 1" },
						duration: { seconds: 210 },
						artists: [{ name: "Artist C" }],
						thumbnail: [{ url: "https://i.ytimg.com/vi/next1234567/hqdefault.jpg" }],
					},
				],
			}),
		},
		getInfo: async () => {
			throw new Error("Should not call WEB getInfo when YTMUSIC getUpNext succeeds");
		},
	};

	const related = await plugin.getRelatedTracks("https://www.youtube.com/watch?v=seed1234567", {
		limit: 5,
		history: [{ id: "hist1234567", url: "https://youtu.be/hist1234567" }],
	});

	assert.equal(related.length, 1);
	assert.equal(related[0].id, "next1234567");
	assert.equal(related[0].title, "Related Music 1");
	assert.equal(related[0].metadata.author, "Artist C");
	assert.equal(related[0].duration, 210000);
});

test("YouTube getRelatedTracks and Mix fallback prioritize Music category over talking videos", async () => {
	const plugin = Object.create(YouTubePlugin.prototype);
	plugin.options = {};
	plugin.ready = Promise.resolve();
	plugin.debug = () => {};

	const infoById = {
		anchor12345: {
			basic_info: { id: "anchor12345", title: "Anchor Song", category: "Music", duration: 180, author: "Singer" },
			watch_next_feed: [
				{ content_type: "VIDEO", id: "talk1234567", url: "https://www.youtube.com/watch?v=talk1234567" },
				{ content_type: "VIDEO", id: "song1234567", url: "https://www.youtube.com/watch?v=song1234567" },
			],
		},
		talk1234567: {
			basic_info: { id: "talk1234567", title: "Minecraft Talk", category: "Gaming", duration: 1500, author: "Gamer" },
		},
		song1234567: {
			basic_info: { id: "song1234567", title: "Another Song", category: "Music", duration: 200, author: "Artist" },
		},
	};

	plugin.client = {
		music: {
			getUpNext: async () => ({ contents: [] }),
		},
		getInfo: async (id) => infoById[id],
	};

	const related = await plugin.getRelatedTracks("https://www.youtube.com/watch?v=anchor12345", { limit: 2 });
	assert.deepEqual(
		related.map((t) => t.id),
		["song1234567", "talk1234567"],
	);

	const mix = await plugin.search("https://www.youtube.com/watch?v=anchor12345&list=RDanchor12345", "user1");
	assert.equal(mix.playlist?.name, "YouTube Mix");
	assert.deepEqual(
		mix.tracks.map((t) => t.id),
		["anchor12345", "song1234567", "talk1234567"],
	);
});

test("YouTube Mix search uses YTMUSIC getUpNext and keeps anchor first without duplication", async () => {
	const plugin = Object.create(YouTubePlugin.prototype);
	plugin.options = {};
	plugin.ready = Promise.resolve();
	plugin.debug = () => {};
	plugin.client = {
		music: {
			getUpNext: async () => ({
				contents: [
					{
						video_id: "mixitem0001",
						title: { text: "Mix Track 1" },
						duration: { seconds: 150 },
						author: "Artist 1",
					},
					{
						video_id: "AnS-r3ay9a8",
						title: { text: "Eva" },
						duration: { seconds: 201 },
						author: "杨柳",
					},
				],
			}),
		},
	};

	const mix = await plugin.search("https://www.youtube.com/watch?v=AnS-r3ay9a8&list=RDAnS-r3ay9a8&start_radio=1", "user1");
	assert.equal(mix.playlist?.name, "YouTube Mix");
	assert.deepEqual(
		mix.tracks.map((t) => t.id),
		["AnS-r3ay9a8", "mixitem0001"],
	);
});

test("YouTube buildTrack prioritizes artists over channel and populates metadata.music", () => {
	const plugin = Object.create(YouTubePlugin.prototype);
	const track = plugin.buildTrack(
		{
			id: "boKJ5XDs_mY",
			title: "LƯU NIÊN (Official Music Video)",
			duration: { seconds: 238 },
			author: { name: "J97 Official Channel" },
			artists: [{ name: "Jack - J97" }],
		},
		"user1",
	);

	assert.equal(track.metadata.author, "Jack - J97");
	assert.equal(track.metadata.channel, "J97 Official Channel");
	assert.deepEqual(track.metadata.artists, ["Jack - J97"]);
	assert.equal(track.metadata.music.title, "LƯU NIÊN (Official Music Video)");
	assert.equal(track.metadata.music.artist, "Jack - J97");
	assert.equal(track.metadata.music.source, "youtube_music");
});

test("YouTube search prioritizes YTMUSIC for URL and text search, then falls back to regular client", async () => {
	const plugin = Object.create(YouTubePlugin.prototype);
	plugin.options = {};
	plugin.ready = Promise.resolve();
	plugin.debug = () => {};

	let basicInfoCalled = false;
	let videoSearchCalled = false;
	plugin.client = {
		getBasicInfo: async (id) => {
			basicInfoCalled = true;
			return {
				basic_info: {
					id,
					title: id === "nxnn0pZJN8M" ? "Full 1 - 10 | Mỗi Giây Tăng Một Năm Tu Vi | Đại Sư Huynh" : "Fallback Video",
					duration: 120,
					author: id === "nxnn0pZJN8M" ? "Đại Sư Huynh" : "Channel Name",
				},
			};
		},
		music: {
			getUpNext: async (id) => {
				if (id === "boKJ5XDs_mY") {
					return {
						contents: [
							{
								type: "PlaylistPanelVideo",
								video_id: "boKJ5XDs_mY",
								title: { text: "LƯU NIÊN" },
								artists: [{ name: "Jack - J97" }],
								duration: { seconds: 238 },
								endpoint: {
									payload: {
										watchEndpointMusicSupportedConfigs: {
											watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_ATV" },
										},
									},
								},
							},
						],
					};
				}
				if (id === "nxnn0pZJN8M") {
					return {
						contents: [
							{
								type: "PlaylistPanelVideo",
								video_id: "nxnn0pZJN8M",
								title: { text: "Full 1 - 10 | Mỗi Giây Tăng Một Năm Tu Vi | Đại Sư Huynh" },
								artists: [{ name: "Đại Sư Huynh" }],
								duration: { seconds: 3357 },
								endpoint: {
									payload: {
										watchEndpointMusicSupportedConfigs: {
											watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_UGC" },
										},
									},
								},
							},
						],
					};
				}
				return { contents: [] };
			},
			search: async (q) => {
				if (q === "lưu niên") {
					return {
						songs: {
							contents: [
								{
									type: "MusicResponsiveListItem",
									id: "boKJ5XDs_mY",
									title: "LƯU NIÊN",
									artists: [{ name: "Jack - J97" }],
									duration: { seconds: 238 },
								},
							],
						},
					};
				}
				return { songs: { contents: [] } };
			},
		},
		search: async () => {
			videoSearchCalled = true;
			return {
				videos: [{ id: "vid999", title: "Normal Search Video", duration: { seconds: 90 }, author: "Uploader" }],
			};
		},
	};

	// 1. URL hits music.getUpNext without calling getBasicInfo
	const urlRes = await plugin.search("https://www.youtube.com/watch?v=boKJ5XDs_mY", "user1");
	assert.equal(basicInfoCalled, false);
	assert.equal(urlRes.tracks[0].title, "LƯU NIÊN");
	assert.equal(urlRes.tracks[0].metadata.author, "Jack - J97");
	assert.equal(urlRes.tracks[0].metadata.music.source, "youtube_music");

	// 2. Regular UGC video in music.getUpNext falls back to getBasicInfo and does NOT get metadata.music
	const ugcRes = await plugin.search("https://www.youtube.com/watch?v=nxnn0pZJN8M", "user1");
	assert.equal(basicInfoCalled, true);
	assert.equal(ugcRes.tracks[0].metadata.author, "Đại Sư Huynh");
	assert.equal(ugcRes.tracks[0].metadata.music, undefined);
	assert.equal(ugcRes.tracks[0].metadata.artists, undefined);

	// 3. URL missing from music falls back to getBasicInfo without metadata.music
	const urlFallbackRes = await plugin.search("https://www.youtube.com/watch?v=fallback123", "user1");
	assert.equal(urlFallbackRes.tracks[0].title, "Fallback Video");
	assert.equal(urlFallbackRes.tracks[0].metadata.music, undefined);

	// 4. Text search hits music.search without calling regular client.search
	const textRes = await plugin.search("lưu niên", "user1");
	assert.equal(videoSearchCalled, false);
	assert.equal(textRes.tracks[0].title, "LƯU NIÊN");
	assert.equal(textRes.tracks[0].metadata.music.source, "youtube_music");

	// 5. Text search with empty music results falls back to regular client.search without metadata.music
	const textFallbackRes = await plugin.search("non music query", "user1");
	assert.equal(videoSearchCalled, true);
	assert.equal(textFallbackRes.tracks[0].title, "Normal Search Video");
	assert.equal(textFallbackRes.tracks[0].metadata.music, undefined);
});
