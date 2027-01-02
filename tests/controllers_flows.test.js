const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

const { Bus } = require("../ziplayer/dist/bus/index.js");
const { FlowRegistry, registerDefaultFlows } = require("../ziplayer/dist/flows/index.js");
const { createControllers } = require("../ziplayer/dist/controllers/index.js");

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
		search: async (query, requestedBy) => ({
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

test("M3: controllers + default flows execute play.request -> play.start -> track.end -> skip -> destroy", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const controllers = createControllers(bus);
	controllers.plugins.addPlugin(makeMockPlugin());

	const events = [];
	bus.on("*", (_payload, meta) => events.push(meta.type));

	const playerId = "guild-1";
	controllers.audio.ensure(playerId, { volume: 80 });
	try {
		// Play a query via play.request
		const state = await flows.run("play.request", {
			playerId,
			query: "mock song",
			requestedBy: "u1",
			player: { id: playerId, options: { extractorTimeout: 5000 }, hasFilters: false },
		});

		assert.equal(state.track.title, "Result: mock song");
		assert.ok(controllers.audio.get(playerId)?.activeResource, "AudioResource should be created and active");
		assert.ok(events.includes("queued"));
		assert.ok(events.includes("track.started"));

		// Queue another track and skip to it
		await bus.exec("queue.add", { playerId, track: makeTrack("2", "Second Track"), alreadyPlaying: true });
		const skippedTo = await bus.value("skip", {
			playerId,
			player: { id: playerId, options: { extractorTimeout: 5000 }, hasFilters: false },
		});
		assert.equal(skippedTo.id, "2");
		assert.equal(controllers.queue.get(playerId).currentTrack.id, "2");

		// Previous goes back to track 1
		const prev = await bus.value("previous", {
			playerId,
			player: { id: playerId, options: { extractorTimeout: 5000 }, hasFilters: false },
		});
		assert.equal(prev.id, "1");

		// Destroy flow
		await flows.run("player.destroy", { playerId });
		assert.ok(events.includes("destroyed"));
	} finally {
		controllers.detachPlayer(playerId);
		controllers.dispose();
		bus.dispose();
	}
});

test("M3: queue next.pick respects loopMode and autoPlay willNext", async () => {
	const bus = new Bus();
	const controllers = createControllers(bus);
	const pid = "g-loop";
	const entry = controllers.queue.ensure(pid);

	const t1 = makeTrack("1");
	const t2 = makeTrack("2");
	entry.currentTrack = t1;
	entry.tracks.push(t2);
	entry.loopMode = "track";

	assert.equal((await bus.value("next.pick", { playerId: pid })).id, "1");
	assert.equal((await bus.value("next.pick", { playerId: pid, ignoreLoop: true })).id, "2");

	entry.loopMode = "off";
	entry.autoPlay = true;
	entry.addRelatedNow([makeTrack("3")]);
	await bus.exec("next.compute", { playerId: pid, queueVersion: entry.version });
	assert.equal(entry.willNext.id, "3");
	assert.equal((await bus.value("next.pick", { playerId: pid })).id, "3");

	controllers.dispose();
	bus.dispose();
});

test("M3: describe() renders all 10 default flows with registered handlers", () => {
	const bus = new Bus();
	const flows = new FlowRegistry(bus);
	const names = registerDefaultFlows(flows);
	const controllers = createControllers(bus);

	assert.equal(names.length, 10);
	for (const name of names) {
		const text = flows.describe(name);
		assert.ok(text.includes(name));
	}
	const playStartDesc = flows.describe("play.start");
	assert.ok(playStartDesc.includes("StreamController"));
	assert.ok(playStartDesc.includes("AudioController"));

	controllers.dispose();
	bus.dispose();
});

test("M3: autoPlay works both when enabled before play.request and when toggled mid-track", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const controllers = createControllers(bus);
	controllers.plugins.addPlugin(makeMockPlugin());

	const pid = "g-autoplay";
	controllers.audio.ensure(pid);
	try {
		// Case 1: enabled before play.request
		controllers.queue.setAutoPlay(pid, true);
		await flows.run("play.request", {
			playerId: pid,
			query: "mock song",
			requestedBy: "u1",
			player: { id: pid, options: { extractorTimeout: 5000 }, hasFilters: false },
		});
		assert.ok(controllers.queue.get(pid).willNext, "willNext should be populated after play.request");

		// Case 2: disabled during play, then toggled ON mid-track
		controllers.queue.setAutoPlay(pid, false);
		assert.equal(controllers.queue.get(pid).willNext, null);
		controllers.queue.setAutoPlay(pid, true);
		const picked = await bus.value("next.pick", { playerId: pid });
		assert.ok(picked, "next.pick should pick related track when autoPlay toggled mid-track");
	} finally {
		controllers.detachPlayer(pid);
		controllers.dispose();
		bus.dispose();
	}
});

test("ConnectionController: fails fast on Destroyed, logs Disconnected reason/closeCode, and retries once", async () => {
	const { VoiceConnectionStatus, VoiceConnectionDisconnectReason } = require("../ziplayer/node_modules/@discordjs/voice");
	const debugLogs = [];
	const bus = new Bus({
		defaultTimeoutMs: 5000,
		log: (level, message) => debugLogs.push(`${level}: ${message}`),
	});
	const flows = new FlowRegistry(bus);
	registerDefaultFlows(flows);
	const controllers = createControllers(bus);

	const pid = "g-conn-retry";
	// Long readyTimeoutMs so test proves fail-fast on Destroyed rather than 20s timeout
	controllers.connections.attach(pid, { readyTimeoutMs: 10_000, connectRetries: 1 });

	let joinCount = 0;
	const channel = {
		id: "vc-1",
		guildId: pid,
		guild: {
			voiceAdapterCreator: () => ({
				sendPayload: (payload) => {
					if (!payload?.d?.channel_id) return true;
					joinCount++;
					const attempt = joinCount;
					setTimeout(() => {
						const conn = controllers.connections.getDiscordConnection(pid);
						if (!conn) return;
						if (attempt === 1) {
							conn.emit(
								VoiceConnectionStatus.Disconnected,
								{ status: VoiceConnectionStatus.Signalling },
								{
									status: VoiceConnectionStatus.Disconnected,
									reason: VoiceConnectionDisconnectReason.WebSocketClose,
									closeCode: 4014,
								},
							);
							conn.destroy();
						} else {
							conn.state = { ...conn.state, status: VoiceConnectionStatus.Ready };
						}
					}, 20);
					return true;
				},
				destroy: () => {},
			}),
		},
	};

	const startedAt = Date.now();
	try {
		const res = await flows.run("conn.connect", { playerId: pid, kind: "discord", channel }, { playerId: pid });
		const elapsed = Date.now() - startedAt;
		assert.ok(res.connection, "should succeed on retry");
		assert.equal(joinCount, 2, "should have attempted joinVoiceChannel twice");
		assert.ok(elapsed < 3000, `should fail fast on Destroyed and retry quickly, took ${elapsed}ms`);
		assert.ok(
			debugLogs.some((l) => l.includes("reason=WebSocketClose") && l.includes("closeCode=4014")),
			`expected Disconnected reason/closeCode in debug logs, got: ${debugLogs.join(" | ")}`,
		);
	} finally {
		controllers.detachPlayer(pid);
		controllers.dispose();
		bus.dispose();
	}
});
