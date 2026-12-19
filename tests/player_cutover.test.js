const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { PlayerManager } = require("../ziplayer/dist/index.js");

function makeTrack(id, title = `Track ${id}`) {
	return {
		id,
		title,
		url: `https://example.com/track/${id}`,
		duration: 120_000,
		requestedBy: "user-1",
		source: "mock",
	};
}

function makeMockPlugin() {
	return {
		name: "mock",
		version: "1.0.0",
		priority: 10,
		canHandle: (q) => q.includes("mock") || q.startsWith("https://example.com"),
		search: async (query) => ({
			tracks: [makeTrack("1", `Result: ${query}`)],
			query,
			source: "mock",
		}),
		getStream: async (track) => ({
			stream: Readable.from([Buffer.from("OggS-mock-audio-data")]),
			streamType: "ogg/opus",
			track,
		}),
		getRelatedTracks: async (track) => [makeTrack("rel-1", `Related to ${track.title}`)],
	};
}

test("M4: PlayerManager + Player thin facade play -> skip -> previous -> pause/resume -> destroy", async () => {
	const manager = new PlayerManager({
		plugins: [makeMockPlugin()],
		extractorTimeout: 5000,
	});

	const seenEvents = [];
	manager.on("trackStart", (_p, track) => seenEvents.push(`trackStart:${track.id}`));
	manager.on("playerPause", () => seenEvents.push("playerPause"));
	manager.on("playerResume", () => seenEvents.push("playerResume"));
	manager.on("playerDestroy", () => seenEvents.push("playerDestroy"));

	const player = await manager.create("guild-cutover");
	try {
		const ok = await player.play("mock song", "user-1");
		assert.ok(ok);
		assert.equal(player.queue.currentTrack.title, "Result: mock song");
		assert.ok(seenEvents.includes("trackStart:1"));

		await player.pause();
		assert.equal(player.isPaused, true);
		assert.ok(seenEvents.includes("playerPause"));

		await player.resume();
		assert.equal(player.isPaused, false);
		assert.ok(seenEvents.includes("playerResume"));

		await player.queue.add(makeTrack("2", "Second Track"));
		const next = await player.skip();
		assert.equal(next.id, "2");
		assert.equal(player.queue.currentTrack.id, "2");

		const prev = await player.previous();
		assert.equal(prev.id, "1");
		assert.equal(player.queue.currentTrack.id, "1");

		await player.setVolume(75);
		assert.equal(player.volume, 75);

		await player.destroy();
		assert.equal(player.isDestroyed, true);
		assert.ok(seenEvents.includes("playerDestroy"));
		assert.equal(manager.has("guild-cutover"), false);
	} finally {
		await manager.dispose();
	}
});

test("M4: PlayerManager flows patch option customizes flow at creation", async () => {
	let patchedCalled = false;
	const manager = new PlayerManager({
		plugins: [makeMockPlugin()],
		flows: {
			"play.start": (f) => {
				f.insertBefore("track.load", {
					kind: "code",
					id: "custom.hook",
					opts: {
						run: () => {
							patchedCalled = true;
						},
					},
				});
			},
		},
	});

	const player = await manager.create("guild-patch");
	try {
		await player.play("mock song", "user-1");
		assert.equal(patchedCalled, true);
	} finally {
		await manager.dispose();
	}
});
