"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PlayerManager } = require("../ziplayer/dist/index.js");
const { lyricsExt } = require("../extensions/dist/index.js");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createTrack(id, title) {
	return {
		id,
		title,
		url: `https://example.com/${id}`,
		duration: 120,
		requestedBy: { id: "user-1", username: "Tester" },
	};
}

function attachTrackState(player, trackRef, timeRef) {
	Object.defineProperty(player, "queue", {
		configurable: true,
		get: () => ({ currentTrack: trackRef.value }),
	});
	player.getTime = () => ({ current: timeRef.value, total: 120_000 });
}

test("lyricsExt: seeking backward after the last line re-syncs without reloading or re-emitting lyricsCreate", async () => {
	const ext = new lyricsExt();
	const manager = new PlayerManager({ extensions: [ext] });
	const player = await manager.create("guild-seek-after-end", { extensions: ["lyricsExt"] });

	const track = createTrack("t1", "Song One");
	const trackRef = { value: track };
	const timeRef = { value: 0 };
	attachTrackState(player, trackRef, timeRef);

	let fetchCalls = 0;
	let createCount = 0;
	const changes = [];

	ext.fetch = async () => {
		fetchCalls++;
		return {
			provider: "lrclib",
			syncType: "line",
			text: "Line 1\nLine 2",
			synced: "[00:00.01] Line 1\n[00:00.03] Line 2",
		};
	};

	manager.on("lyricsCreate", () => {
		createCount++;
	});
	manager.on("lyricsChange", (_p, _t, res) => {
		if (res.current) changes.push(res.current);
	});

	try {
		player.bus.emit(player.playerId, "track.started", { track });
		await wait(80);

		assert.equal(fetchCalls, 1);
		assert.equal(createCount, 1);
		assert.deepEqual(changes, ["Line 1", "Line 2"]);

		// Simulate seeking backward after the last line has already played:
		// stream.reposition emits track.started (same track) and track.seeked.
		timeRef.value = 10;
		player.bus.emit(player.playerId, "track.started", { track });
		player.bus.emit(player.playerId, "track.seeked", { position: 10 });
		await wait(60);

		assert.equal(fetchCalls, 1, "must not re-fetch lyrics on seek");
		assert.equal(createCount, 1, "must not emit lyricsCreate again on seek");
		assert.deepEqual(changes, ["Line 1", "Line 2", "Line 1", "Line 2"]);
	} finally {
		await manager.dispose();
	}
});

test("lyricsExt: keeps syncing across changePlayerId", async () => {
	const ext = new lyricsExt();
	const manager = new PlayerManager({ extensions: [ext] });
	const player = await manager.create("guild-old", { extensions: ["lyricsExt"] });

	const track = createTrack("t2", "Song Two");
	const trackRef = { value: track };
	const timeRef = { value: 0 };
	attachTrackState(player, trackRef, timeRef);

	const changes = [];
	ext.fetch = async () => ({
		provider: "lrclib",
		syncType: "line",
		text: "First\nSecond",
		synced: "[00:00.01] First\n[00:00.08] Second",
	});

	manager.on("lyricsChange", (_p, _t, res) => {
		if (res.current) changes.push(res.current);
	});

	try {
		player.bus.emit(player.playerId, "track.started", { track });
		await wait(35);
		assert.deepEqual(changes, ["First"]);

		player.changePlayerId("guild-new");
		assert.equal(player.playerId, "guild-new");

		// Wait for the scheduled second line to fire under the new playerId.
		await wait(80);
		assert.deepEqual(changes, ["First", "Second"]);

		// Verify bus events emitted with the new playerId still sync and clear.
		timeRef.value = 10;
		player.bus.emit("guild-new", "track.seeked", { position: 10 });
		await wait(20);
		assert.deepEqual(changes, ["First", "Second", "First"]);

		player.bus.emit("guild-new", "audio.idle", {});
		await wait(90);
		assert.deepEqual(changes, ["First", "Second", "First"]);
	} finally {
		await manager.dispose();
	}
});

test("lyricsExt: crossfading to a track without lyrics without audio.idle clears old schedule", async () => {
	const ext = new lyricsExt();
	const manager = new PlayerManager({ extensions: [ext] });
	const player = await manager.create("guild-crossfade", { extensions: ["lyricsExt"] });

	const trackA = createTrack("tA", "Track With Lyrics");
	const trackB = createTrack("tB", "Instrumental Track");
	const trackRef = { value: trackA };
	const timeRef = { value: 0 };
	attachTrackState(player, trackRef, timeRef);

	const changes = [];
	ext.fetch = async (track) => {
		if (track.id === "tA") {
			return {
				provider: "lrclib",
				syncType: "line",
				text: "A1\nA2",
				synced: "[00:00.01] A1\n[00:00.07] A2",
			};
		}
		return null;
	};

	manager.on("lyricsChange", (_p, track, res) => {
		if (res.current) changes.push(`${track.id}:${res.current}`);
	});

	try {
		player.bus.emit(player.playerId, "track.started", { track: trackA });
		await wait(30);
		assert.deepEqual(changes, ["tA:A1"]);

		// Crossfade to trackB without emitting audio.idle
		trackRef.value = trackB;
		timeRef.value = 0;
		player.bus.emit(player.playerId, "track.started", { track: trackB });

		// Wait past trackA's second line time (70ms)
		await wait(90);
		assert.deepEqual(changes, ["tA:A1"], "old track schedule must not emit during new track");
	} finally {
		await manager.dispose();
	}
});
