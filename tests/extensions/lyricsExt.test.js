const test = require("node:test");
const assert = require("node:assert/strict");

const { PlayerManager } = require("../../ziplayer/dist");
const { lyricsExt } = require("../../extensions/dist");

function makeTrack(id = "t1", title = "Track 1", author) {
	return {
		id,
		title,
		url: `https://example.com/${id}`,
		duration: 210,
		requestedBy: "tester",
		source: "test",
		metadata: author ? { author } : {},
	};
}

test("lyricsExt attaches lyrics on track.started and emits event", async (t) => {
	const ext = new lyricsExt(null, { autoFetchOnTrackStart: true });
	// Stub fetch to avoid network
	ext.fetch = async (track) => ({
		provider: "lrclib",
		source: "LRCLIB",
		url: "https://lrclib.net/",
		text: `Lyrics for ${track.title}`,
		synced: null,
		trackName: track.title,
		artistName: (track.metadata && track.metadata.author) || undefined,
		albumName: undefined,
		matchedBy: "test",
		lang: null,
	});

	const mgr = new PlayerManager({ extensions: [ext] });
	t.after(() => mgr.destroy());

	const player = await mgr.create("guild-lyrics-1", { extensions: ["lyricsExt"] });

	let payload = null;
	let changed = null;
	mgr.on("lyricsCreate", (plr, track, res) => {
		payload = { plr, track, res };
	});
	mgr.on("lyricsChange", (plr, track, res) => {
		changed = { plr, track, res };
	});

	const track = makeTrack("a1", "Artist - Song Title (Official Video) [Lyrics]", "Artist");
	player.bus.emit(player.playerId, "track.started", { track });

	await new Promise((r) => setTimeout(r, 20));

	assert.ok(payload, "lyricsCreate should be emitted");
	assert.equal(payload.plr, player);
	assert.equal(payload.track.id, "a1");
	assert.ok(payload.track.metadata && payload.track.metadata.lyrics, "lyrics should be attached to metadata");
	assert.equal(payload.track.metadata.lyrics.provider, "lrclib");
	assert.equal(typeof payload.track.metadata.lyrics.text, "string");
	assert.ok(changed, "lyricsChange should be emitted");
	assert.equal(changed.plr, player);
});

test("a shared lyricsExt instance keeps Bus subscriptions scoped to each attached player", async (t) => {
	const ext = new lyricsExt();
	ext.fetch = async (track) => ({
		provider: "lrclib",
		text: `Lyrics for ${track.title}`,
		synced: null,
		trackName: track.title,
		matchedBy: "test",
	});

	const mgr = new PlayerManager({ extensions: [ext] });
	t.after(() => mgr.destroy());
	const first = await mgr.create("guild-lyrics-shared-1", { extensions: ["lyricsExt"] });
	const second = await mgr.create("guild-lyrics-shared-2", { extensions: ["lyricsExt"] });
	const emitted = [];
	mgr.on("lyricsCreate", (player, track) => emitted.push({ player, track }));

	const publishStart = (player, track) => player.bus.emit(player.playerId, "track.started", { track });
	publishStart(first, makeTrack("shared-first", "First player"));
	publishStart(second, makeTrack("shared-second", "Second player"));
	await new Promise((resolve) => setTimeout(resolve, 20));

	assert.equal(emitted.length, 2);
	assert.equal(emitted[0].player, first, "the same extension instance should handle events in the first player's context");
	assert.equal(emitted[1].player, second, "the same extension instance should handle events in the second player's context");

	await first.detachExtension(ext);
	publishStart(second, makeTrack("shared-second-after-detach", "Second remains attached"));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(emitted.length, 3, "detaching from one player should not remove the other player's Bus subscription");
	assert.equal(emitted[2].player, second);
});

test("lyricsExt releases listeners and its active schedule when detached", async (t) => {
	const ext = new lyricsExt();
	ext.fetch = async (track) => ({
		provider: "lrclib",
		source: "LRCLIB",
		url: "https://lrclib.net/",
		text: "lyrics",
		synced: Array.from({ length: 100 }, (_, index) => `[00:${String(index).padStart(2, "0")}.00]line ${index}`).join("\n"),
		trackName: track.title,
		matchedBy: "test",
		lang: null,
	});

	const mgr = new PlayerManager({ extensions: [ext] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("guild-lyrics-cleanup", { extensions: ["lyricsExt"] });
	const track = makeTrack("cleanup", "Cleanup test");
	player.bus.emit(player.playerId, "track.started", { track });
	await new Promise((resolve) => setTimeout(resolve, 20));

	const schedule = ext.schedules.get(player.guildId);
	assert.ok(schedule, "synced lyrics should create a schedule");
	assert.ok(schedule.timer, "only the next lyric line should have an active timer");

	assert.equal(await player.detachExtension(ext), true);
	assert.equal(ext.schedules.size, 0, "detaching should release the schedule and its lyric lines");
	const detachedTrack = makeTrack("after-detach", "After detach");
	player.bus.emit(player.playerId, "track.started", { track: detachedTrack });
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(ext.schedules.size, 0, "detached extensions should no longer receive Bus events");
});

test("lyricsExt falls back to lyrics.ovh in auto mode when lrclib is not found", async () => {
	const ext = new lyricsExt(null, { provider: "auto" });
	// Force fallback path
	ext.queryLastWave = async () => null;
	ext.queryLrcRed = async () => null;
	ext.queryAMLL = async () => null;
	ext.queryLyricsDB = async () => null;
	ext.queryLRCLIB = async () => null;
	ext.queryLyricsOVH = async () => "plain lyrics text";

	const res = await ext.fetch(makeTrack("b1", "Some Title", "Some Artist"));
	assert.ok(res);
	assert.equal(res.provider, "lyricsovh");
	assert.equal(res.text, "plain lyrics text");
	assert.equal(res.synced, null);
});

test("lyricsExt sanitizes title passed to provider", async () => {
	const ext = new lyricsExt(null, { provider: "lrclib" });
	let seen = null;
	ext.queryLRCLIB = async (input) => {
		seen = input; // capture title/artist we pass to lrclib
		return { plainLyrics: "x", syncedLyrics: null };
	};

	const raw = "Artist - My Song (Official Video) [Lyrics] ft. Someone | 4K";
	await ext.fetch(makeTrack("c1", raw));

	assert.ok(seen);
	assert.equal(seen.title, "My Song");
	assert.equal(seen.artist, "Artist");
});

test("lyricsExt resyncs to position and scales speed on track.started reposition, track.seeked, and filter.applied", async (t) => {
	const ext = new lyricsExt(null, { autoFetchOnTrackStart: true });
	let fetchCount = 0;
	ext.fetch = async (track) => {
		fetchCount++;
		return {
			provider: "lrclib",
			source: "LRCLIB",
			url: "https://lrclib.net/",
			text: "line 0\nline 10\nline 20",
			synced: "[00:00.00]line 0\n[00:10.00]line 10\n[00:20.00]line 20\n[00:20.15]line 20.15",
			trackName: track.title,
			matchedBy: "test",
			lang: null,
		};
	};

	const mgr = new PlayerManager({ extensions: [ext] });
	t.after(() => mgr.destroy());
	const player = await mgr.create("guild-lyrics-resync", { extensions: ["lyricsExt"] });
	const lines = [];
	mgr.on("lyricsChange", (_plr, _track, res) => {
		if (res.current) lines.push(res.current);
	});

	const track = makeTrack("r1", "Resync Test");
	mgr.controllers.queue.ensure(player.playerId).currentTrack = track;
	player.bus.emit(player.playerId, "track.started", { track });
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(fetchCount, 1);
	assert.deepEqual(lines, ["line 0"]);

	// Simulate stream.reposition (track.started for same track at 12_000ms) + filter.applied with nightcore (1.5x)
	const nightcore = { name: "nightcore", ffmpegFilter: "aresample=48000,asetrate=48000*1.5", description: "Nightcore" };
	await player.filter.add(nightcore, { apply: false });
	player.getTime = () => ({ current: 12_000, total: 210_000 });
	player.bus.emit(player.playerId, "track.started", { track });
	player.bus.emit(player.playerId, "filter.applied", {
		filters: [nightcore],
		position: 12_000,
	});
	assert.equal(fetchCount, 1, "reposition on the same track must not re-fetch lyrics");
	assert.equal(lines.at(-1), "line 10", "lyrics must jump to 12_000ms instead of resetting to 0ms");

	// Seek to 20_000ms with nightcore (1.5x): 20_150ms should fire in ~100ms (150ms / 1.5), not 150ms
	player.bus.emit(player.playerId, "track.seeked", { track, position: 20_000 });
	assert.equal(lines.at(-1), "line 20");
	await new Promise((r) => setTimeout(r, 125));
	assert.equal(lines.at(-1), "line 20.15", "next line should advance at 1.5x speed");
});

test("lyrics.ovh searches /suggest first to resolve artist.name before /v1/{artist}/{title}", async () => {
	const ext = new lyricsExt(null, { provider: "lyricsovh" });
	const calls = [];
	ext.httpGet = async (url) => {
		calls.push(url);
		if (url.startsWith("https://api.lyrics.ovh/suggest/")) {
			return {
				data: [
					{
						id: 1,
						title: "Creep",
						duration: 238,
						artist: { id: 10, name: "Radiohead" },
						album: { title: "Pablo Honey" },
					},
				],
			};
		}
		if (url === "https://api.lyrics.ovh/v1/Radiohead/Creep") {
			return { lyrics: "When you were here before\nCouldn't look you in the eye" };
		}
		return null;
	};

	const res = await ext.fetch(makeTrack("ovh1", "Creep", "Wrong YouTube Channel"));
	assert.ok(res);
	assert.equal(res.provider, "lyricsovh");
	assert.equal(res.artistName, "Radiohead");
	assert.equal(res.trackName, "Creep");
	assert.match(res.text, /When you were here before/);
	assert.ok(calls[0].startsWith("https://api.lyrics.ovh/suggest/"));
	assert.equal(calls[1], "https://api.lyrics.ovh/v1/Radiohead/Creep");
});

test("lrc.red sends User-Agent and X-Client-ID, credits lrc.red, and parses enhanced LRC word timing", async () => {
	const ext = new lyricsExt(null, { provider: "lrcred" });
	const seenHeaders = [];
	ext.httpGet = async (url, extraHeaders) => {
		seenHeaders.push({ url, extraHeaders });
		if (url.startsWith("https://lrc.red/search.json")) {
			return {
				hits: [
					{
						isrc: "GBAYE9200070",
						title: "Creep",
						artist: "Radiohead",
						album: "Pablo Honey",
						duration: 238.64,
						cover: "https://lrc.red/s/GBAYE9200070.webp",
						color: "#e9a615",
					},
				],
			};
		}
		if (url === "https://lrc.red/s/GBAYE9200070.lrc") {
			return [
				"[ti:Creep]",
				"[ar:Radiohead]",
				"[00:19.76]<00:19.76>When <00:20.11>you were <00:20.33>here <00:20.61>before <00:21.90>",
				"[00:24.59]<00:24.59>Couldn't <00:25.03>look <00:25.36>you",
			].join("\n");
		}
		return null;
	};

	const track = makeTrack("lr1", "Creep", "Radiohead");
	track.duration = 239;
	const res = await ext.fetch(track);

	assert.ok(res);
	assert.equal(res.provider, "lrcred");
	assert.equal(res.source, "lrc.red");
	assert.equal(res.url, "https://lrc.red/");
	assert.equal(res.syncType, "word");
	assert.equal(res.isrc, "GBAYE9200070");
	assert.equal(res.cover, "https://lrc.red/s/GBAYE9200070.webp?size=300");
	assert.equal(res.lines.length, 2);
	assert.equal(res.lines[0].text, "When you were here before");
	assert.ok(res.lines[0].words.length >= 4);
	assert.equal(seenHeaders[0].extraHeaders["X-Client-ID"], seenHeaders[0].extraHeaders["User-Agent"]);
	assert.match(seenHeaders[0].extraHeaders["User-Agent"], /ZiPlayer\/1\.1\.0/);

	// parseLRC should strip inline <mm:ss.xx> tags for clean line display
	const parsedLines = ext.parseLRC(res.synced);
	assert.equal(parsedLines[0].text, "When you were here before");
});

test("lastwave, amll, and lyricsdb parse word-sync and TTML correctly", async () => {
	const ext = new lyricsExt();

	// 1. LastWave
	ext.httpGet = async (url) => {
		if (url.startsWith("https://clashgram.org/v1/search")) {
			return {
				results: [
					{
						id: 38889304,
						title: "Lưu Niên",
						artist: "Jack - J97",
						durationMs: 194000,
						syncType: "word",
						isrc: "VNA0R2602569",
					},
				],
			};
		}
		if (url === "https://clashgram.org/v1/lyrics?isrc=VNA0R2602569") {
			return {
				id: 38889304,
				isrc: "VNA0R2602569",
				title: "LƯU NIÊN",
				artist: "Jack - J97",
				album: "LƯU NIÊN",
				durationMs: 194000,
				syncType: "word",
				lines: [
					{
						start: 25343,
						end: 30610,
						isBg: false,
						vocalist: "v1",
						text: "Nếu có thể xin em đừng rời xa anh",
						words: [
							{ start: 25343, end: 25582, text: "Nếu" },
							{ start: 25582, end: 25822, text: "có" },
						],
					},
				],
			};
		}
		return null;
	};

	const lwTrack = makeTrack("lw1", "Lưu Niên", "Jack - J97");
	lwTrack.duration = 194;
	const lw = await ext.fetch(lwTrack, { provider: "lastwave" });
	assert.ok(lw);
	assert.equal(lw.provider, "lastwave");
	assert.equal(lw.syncType, "word");
	assert.equal(lw.isrc, "VNA0R2602569");
	assert.equal(lw.lines[0].words.length, 2);

	// 2. AMLL + LyricsDB TTML
	const sampleTTML = `<tt xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word" xml:lang="en">
<body><div>
<p begin="1.408" end="8.206" ttm:agent="v1">
<span begin="1.408" end="2.853">Remember </span>
<span begin="3.390" end="3.822">the </span>
<span begin="3.822" end="5.078">feelings</span>
<span ttm:role="x-translation" xml:lang="zh-Hans">记得那份悸动</span>
</p>
</div></body></tt>`;

	ext.httpGet = async (url) => {
		if (url.startsWith("https://api.amll.dev/v1/lyrics/search")) {
			return {
				status: 200,
				data: {
					items: [{ id: 1249815885922391, musicNames: ["Remember"], artistNames: ["Artist"], isrcs: ["ISRC1"] }],
					pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
				},
			};
		}
		if (url === "https://api.amll.dev/v1/lyrics/get?id=1249815885922391") {
			return {
				status: 200,
				data: { id: 1249815885922391, musicNames: ["Remember"], artistNames: ["Artist"], lyrics: sampleTTML },
			};
		}
		if (url.startsWith("https://lyricsdb.kollod.dev/api/lyrics")) {
			return sampleTTML;
		}
		return null;
	};

	const amll = await ext.fetch(makeTrack("am1", "Remember", "Artist"), { provider: "amll" });
	assert.ok(amll);
	assert.equal(amll.provider, "amll");
	assert.equal(amll.syncType, "word");
	assert.equal(amll.lines[0].text, "Remember the feelings");
	assert.equal(amll.lines[0].translation, "记得那份悸动");
	assert.equal(amll.lines[0].words.length, 3);

	const ytTrack = makeTrack("EDt3rQxb_mU", "Remember", "Artist");
	ytTrack.url = "https://www.youtube.com/watch?v=EDt3rQxb_mU";
	const ldb = await ext.fetch(ytTrack, { provider: "lyricsdb" });
	assert.ok(ldb);
	assert.equal(ldb.provider, "lyricsdb");
	assert.equal(ldb.matchedBy, "url");
	assert.equal(ldb.syncType, "word");
	assert.equal(ldb.lines[0].text, "Remember the feelings");
});

test("LastWave fetches a search result without ISRC using its title and artist", async () => {
	const ext = new lyricsExt(null, { provider: "lastwave" });
	const requestedUrls = [];
	ext.httpGet = async (url) => {
		requestedUrls.push(url);
		if (url.startsWith("https://clashgram.org/v1/search")) {
			return {
				results: [{ id: 34124216, title: "Bad Boy", artist: "Cascada", durationMs: 181000, syncType: "word" }],
			};
		}
		if (url === "https://clashgram.org/v1/lyrics?title=Bad+Boy&artist=Cascada") {
			return {
				id: 34124216,
				title: "Bad Boy",
				artist: "Cascada",
				durationMs: 181000,
				syncType: "word",
				lines: [{ start: 1408, end: 8506, text: "Remember the feelings remember the day", words: [] }],
			};
		}
		return null;
	};

	const result = await ext.fetch(makeTrack("lastwave-bad-boy", "Bad Boy", "Cascada"));

	assert.ok(result);
	assert.equal(result.provider, "lastwave");
	assert.equal(result.syncType, "word");
	assert.ok(requestedUrls.includes("https://clashgram.org/v1/lyrics?title=Bad+Boy&artist=Cascada"));
	assert.ok(!requestedUrls.some((url) => url.includes("/v1/lyrics?id=")));
});

test("lyricsExt prioritizes syllable/word-sync over line-sync across providers", async () => {
	const ext = new lyricsExt();
	// LastWave only has line-sync, while AMLL has word-sync with matching ISRC
	ext.queryLastWave = async () => ({
		provider: "lastwave",
		syncType: "line",
		source: "LastWave",
		text: "line text",
		synced: "[00:01.00]line text",
		trackName: "Song",
		artistName: "Artist",
	});
	ext.queryLrcRed = async () => null;
	ext.queryAMLL = async () => ({
		provider: "amll",
		syncType: "word",
		source: "AMLL",
		text: "word text",
		synced: "[00:01.00]<00:01.00>word <00:01.50>text",
		trackName: "Song",
		artistName: "Artist",
		isrc: "US1234567890",
	});
	ext.queryLyricsDB = async () => null;
	ext.queryLRCLIB = async () => null;
	ext.queryLyricsOVH = async () => null;

	const track = makeTrack("p1", "Song", "Artist");
	track.metadata.isrc = "US1234567890";
	const res = await ext.fetch(track);

	assert.ok(res);
	assert.equal(res.provider, "amll");
	assert.equal(res.syncType, "word");
});

test("an explicitly selected lyrics provider does not fall back to another provider", async () => {
	const ext = new lyricsExt(null, { provider: "lastwave" });
	let fallbackCalled = false;
	ext.queryLastWave = async () => null;
	ext.queryLrcRed = async () => {
		fallbackCalled = true;
		return {
			provider: "lrcred",
			syncType: "word",
			text: "fallback lyrics",
		};
	};

	const result = await ext.fetch(makeTrack("strict-provider", "Song", "Artist"));

	assert.equal(result, null);
	assert.equal(fallbackCalled, false);
});

test("a provider array tries only the listed providers in order", async () => {
	const ext = new lyricsExt(null, { provider: ["lastwave", "lrcred"] });
	const called = [];
	ext.queryLastWave = async () => {
		called.push("lastwave");
		return null;
	};
	ext.queryLrcRed = async () => {
		called.push("lrcred");
		return {
			provider: "lrcred",
			syncType: "line",
			text: "listed provider lyrics",
		};
	};
	ext.queryAMLL = async () => {
		called.push("amll");
		return null;
	};

	const result = await ext.fetch(makeTrack("provider-array", "Song", "Artist"));

	assert.equal(result?.provider, "lrcred");
	assert.deepEqual(called, ["lastwave", "lrcred"]);
});

test("lyricsExt prefers metadata.music over raw track title and uploader author", async () => {
	const ext = new lyricsExt(null, { provider: "lrclib" });
	let seen = null;
	ext.queryLRCLIB = async (input) => {
		seen = input;
		return { plainLyrics: "lyrics", syncedLyrics: null };
	};

	const track = {
		id: "boKJ5XDs_mY",
		title: "JACK - J97 | LƯU NIÊN | Album TAM THÁI TỬ - Track No.4",
		url: "https://www.youtube.com/watch?v=boKJ5XDs_mY",
		duration: 238,
		source: "youtube",
		metadata: {
			author: "Random Uploader Channel",
			music: {
				title: "LƯU NIÊN",
				cleanTitle: "LƯU NIÊN",
				artists: ["Jack - J97"],
				artist: "Jack - J97",
				channel: "Random Uploader Channel",
				source: "youtube_music",
			},
		},
	};

	await ext.fetch(track);
	assert.ok(seen);
	assert.equal(seen.title, "LƯU NIÊN");
	assert.equal(seen.artist, "Jack - J97");
});

test("lyricsExt cleans pipe-separated album/track YouTube titles when metadata.music is absent", async () => {
	const ext = new lyricsExt(null, { provider: "lrclib" });
	let seen = null;
	ext.queryLRCLIB = async (input) => {
		seen = input;
		return { plainLyrics: "lyrics", syncedLyrics: null };
	};

	const track = makeTrack("boKJ5XDs_mY", "JACK - J97 | LƯU NIÊN | Album TAM THÁI TỬ - Track No.4", "J97");
	await ext.fetch(track);
	assert.ok(seen);
	assert.equal(seen.title, "LƯU NIÊN");
	assert.equal(seen.artist, "J97");
});

test("lyricsExt strips beat, karaoke, instrumental, and speed-up labels from titles", async () => {
	const ext = new lyricsExt(null, { provider: "lrclib" });
	let seen = null;
	ext.queryLRCLIB = async (input) => {
		seen = input;
		return { plainLyrics: "lyrics", syncedLyrics: null };
	};

	await ext.fetch(makeTrack("b1", "JACK - J97 | LƯU NIÊN | Beat Chuẩn | Tone Nam", "Jack - J97"));
	assert.equal(seen.title, "LƯU NIÊN");

	await ext.fetch(makeTrack("b2", "LƯU NIÊN - Beat Karaoke Instrumental", "Jack - J97"));
	assert.equal(seen.title, "LƯU NIÊN");

	await ext.fetch(makeTrack("b3", "Beat It", "Michael Jackson"));
	assert.equal(seen.title, "Beat It");

	await ext.fetch(makeTrack("b4", "Lưu Niên | Nhạc Trẻ Remix TikTok Triệu View 🎼 Top 20 Nhạc Hay Nhất 2027", "Jack - J97"));
	assert.equal(seen.title, "Lưu Niên");
});
