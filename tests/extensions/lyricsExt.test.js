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

test("lyricsExt falls back to lyrics.ovh when lrclib not found", async () => {
	const ext = new lyricsExt();
	// Force fallback path
	ext.queryLRCLIB = async () => null;
	ext.queryLyricsOVH = async () => "plain lyrics text";

	const res = await ext.fetch(makeTrack("b1", "Some Title", "Some Artist"));
	assert.ok(res);
	assert.equal(res.provider, "lyricsovh");
	assert.equal(res.text, "plain lyrics text");
	assert.equal(res.synced, null);
});

test("lyricsExt sanitizes title passed to provider", async () => {
	const ext = new lyricsExt();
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
