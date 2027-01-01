"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PlayerManager, PlaybackMode } = require("../ziplayer/dist/index.js");
const { lavalinkExt, TrackResolver } = require("../extensions/dist/index.js");

function makeTrack(id, title = `Track ${id}`) {
	return {
		id,
		title,
		url: `https://example.com/${id}`,
		duration: 180_000,
		requestedBy: "user-1",
		source: "mock",
	};
}

test("PlaybackMode.REMOTE: play, pause, resume, seek, setVolume, remote.end, and exitRemoteMode", async () => {
	const calls = [];
	let positionMs = 0;

	const remoteExt = {
		name: "mockRemote",
		version: "1.0.0",
		active(bus) {
			bus.register(
				"mockRemote",
				"search.resolve",
				async (ctx) => {
					const q = String(ctx.input?.query ?? "");
					return { tracks: [makeTrack(q, q)] };
				},
				{ stage: "main", priority: 100, optional: true },
			);
			bus.register(
				"mockRemote",
				"stream.get",
				async (ctx) => {
					const track = ctx.input?.track;
					if (!track) return undefined;
					return {
						track,
						remote: true,
						handle: {
							play: async () => {
								calls.push(["play", track.id]);
							},
							pause: async () => {
								calls.push(["pause"]);
							},
							resume: async () => {
								calls.push(["resume"]);
							},
							stop: async () => {
								calls.push(["stop"]);
							},
							seek: async (pos) => {
								positionMs = pos;
								calls.push(["seek", pos]);
							},
							setVolume: async (vol) => {
								calls.push(["setVolume", vol]);
							},
							destroy: async () => {
								calls.push(["destroy"]);
							},
							getPosition: () => positionMs,
						},
					};
				},
				{ stage: "main", priority: 100, optional: true },
			);
			return true;
		},
	};

	const manager = new PlayerManager({ extensions: [remoteExt], autoCleanup: false });
	const player = await manager.create("guild-remote-1", { leaveOnEnd: false, leaveOnEmpty: false });

	const events = [];
	player.on("trackStart", (t) => events.push(["trackStart", t.id]));
	player.on("trackEnd", (t) => events.push(["trackEnd", t.id]));
	player.on("queueEnd", () => events.push(["queueEnd"]));
	player.on("seek", (p) => events.push(["seek", p.position]));

	assert.equal(player.playbackMode, PlaybackMode.NATIVE);

	const res = await player.play("song-a");
	assert.equal(res.track?.id, "song-a");
	assert.equal(player.playbackMode, PlaybackMode.REMOTE);
	assert.deepEqual(calls[0], ["play", "song-a"]);

	await player.play("song-b");

	assert.equal(await player.pause(), true);
	assert.equal(player.isPaused, true);
	assert.equal(await player.resume(), true);
	assert.equal(player.isPaused, false);

	assert.equal(player.setVolume(65), true);
	assert.equal(await player.seek(42_000), true);
	assert.equal(manager.bus ? true : false, true);
	assert.equal(calls.filter(([c]) => c === "stop").length, 0, "seek in remote mode should not stop/recreate the stream");
	assert.ok(calls.some(([c, v]) => c === "seek" && v === 42_000));

	// Simulate remote track natural finish via remote.end
	await player.bus.try(
		"remote.end",
		{ playerId: player.playerId, player: player.handle(), track: res.track, reason: "finished" },
		{ playerId: player.playerId },
	);

	// song-b should now be playing
	assert.ok(calls.some(([c, id]) => c === "play" && id === "song-b"));
	assert.ok(events.some(([e, id]) => e === "trackEnd" && id === "song-a"));
	assert.ok(events.some(([e, id]) => e === "trackStart" && id === "song-b"));

	// Finish song-b
	await player.bus.try(
		"remote.end",
		{ playerId: player.playerId, player: player.handle(), reason: "finished" },
		{ playerId: player.playerId },
	);
	assert.ok(events.some(([e]) => e === "queueEnd"));

	await player.exitRemoteMode();
	assert.equal(player.playbackMode, PlaybackMode.NATIVE);

	await player.destroy();
	await manager.destroy();
});

test("play.request returns null track without crashing when search.resolve finds nothing", async () => {
	const emptyExt = {
		name: "emptySearch",
		version: "1.0.0",
		active(bus) {
			bus.register("emptySearch", "search.resolve", async () => undefined, { stage: "main", optional: true });
			return true;
		},
	};

	const manager = new PlayerManager({ extensions: [emptyExt], autoCleanup: false });
	const player = await manager.create("guild-empty-1", { leaveOnEnd: false, leaveOnEmpty: false });

	const res = await player.play("nonexistent-query");
	assert.equal(res.track, null);
	assert.deepEqual(res.tracks, []);

	await player.destroy();
	await manager.destroy();
});

test("TrackResolver.searchLavalink falls back to second node on error and preserves prefixes/URLs", async () => {
	const resolver = new TrackResolver(false);
	const queried = [];

	const nodeA = { identifier: "node-a", connected: true, wsConnected: true, sessionId: "s1" };
	const nodeB = { identifier: "node-b", connected: true, wsConnected: true, sessionId: "s2" };

	const nodeManager = {
		selectNode: () => nodeA,
		getAllNodes: () => [nodeA, nodeB],
		loadTracks: async (node, identifier) => {
			queried.push([node.identifier, identifier]);
			if (node === nodeA) {
				return { loadType: "error", data: { message: "SoundCloud blocked" } };
			}
			return {
				loadType: "search",
				data: [
					{
						encoded: "ENCODED_TRACK_1",
						info: {
							identifier: "id-1",
							title: "Miku Song",
							uri: "https://example.com/miku",
							length: 200_000,
							sourceName: "soundcloud",
						},
					},
				],
			};
		},
	};

	const res = await resolver.searchLavalink("miku", "user-1", nodeManager, "scsearch");
	assert.equal(res.tracks.length, 1);
	assert.equal(res.tracks[0].title, "Miku Song");
	assert.deepEqual(queried, [
		["node-a", "scsearch:miku"],
		["node-b", "scsearch:miku"],
	]);

	// Explicit search prefix should not be double-prefixed
	queried.length = 0;
	await resolver.searchLavalink("ytsearch:miku", "user-1", nodeManager, "scsearch");
	assert.equal(queried[0][1], "ytsearch:miku");

	// Any https URL should not be prefixed
	queried.length = 0;
	await resolver.searchLavalink("https://custom.audio.example/song.mp3", "user-1", nodeManager, "scsearch");
	assert.equal(queried[0][1], "https://custom.audio.example/song.mp3");
});

test("lavalinkExt handles conn.create / conn.destroy via Gateway OP 4 and provideStream without dummy stream", async () => {
	const mockClient = new EventEmitter();
	mockClient.user = { id: "bot-123" };

	const gatewayPayloads = [];
	const lava = new lavalinkExt(null, {
		nodes: [{ identifier: "n1", host: "localhost", port: 2333, password: "pw", secure: false }],
		client: mockClient,
		sendGatewayPayload: async (guildId, payload) => {
			gatewayPayloads.push({ guildId, payload });
			if (payload.d.channel_id) {
				// Simulate Discord returning VOICE_STATE_UPDATE + VOICE_SERVER_UPDATE
				queueMicrotask(() => {
					mockClient.emit("raw", {
						t: "VOICE_STATE_UPDATE",
						d: { guild_id: guildId, user_id: "bot-123", session_id: "voice-sess-1", channel_id: payload.d.channel_id },
					});
					mockClient.emit("raw", {
						t: "VOICE_SERVER_UPDATE",
						d: { guild_id: guildId, token: "voice-tok-1", endpoint: "voice.discord.gg:443" },
					});
				});
			}
		},
	});

	// Stub node initialization so no real WebSocket/REST is opened
	const playerUpdates = [];
	const fakeNode = {
		identifier: "n1",
		connected: true,
		wsConnected: true,
		sessionId: "lava-sess-1",
		players: new Set(),
		rest: {
			patch: async (_url, body) => {
				playerUpdates.push(body);
				return { data: {} };
			},
			delete: async () => ({ data: {} }),
		},
	};
	lava.nodeManager.initializeConnections = async () => {};
	lava.nodeManager.selectNode = () => fakeNode;
	lava.nodeManager.getAllNodes = () => [fakeNode];
	lava.nodeManager.updatePlayer = async (_node, _guildId, payload) => {
		playerUpdates.push(payload);
	};
	lava.nodeManager.destroyPlayer = async () => {};

	const manager = new PlayerManager({ extensions: [lava], autoCleanup: false });
	const player = await manager.create("guild-lava-1", {
		leaveOnEnd: false,
		leaveOnEmpty: false,
		extensions: ["lavalinkExt"],
	});

	const fakeChannel = {
		id: "vc-1",
		guildId: "guild-lava-1",
		guild: { id: "guild-lava-1", voiceAdapterCreator: () => ({}) },
	};

	await player.connect(fakeChannel);
	assert.ok(player.connection, "player.connection should be populated by remote conn.create");
	assert.equal(player.connection.joinConfig.channelId, "vc-1");
	assert.equal(gatewayPayloads.length, 1);
	assert.equal(gatewayPayloads[0].payload.op, 4);
	assert.equal(gatewayPayloads[0].payload.d.channel_id, "vc-1");

	const track = {
		id: "t1",
		title: "Lavalink Song",
		url: "https://example.com/t1",
		duration: 120_000,
		requestedBy: "user-1",
		source: "youtube",
		metadata: { lavalink: { encoded: "ENCODED_XYZ" } },
	};

	const streamInfo = await lava.provideStream({ playerId: player.playerId, bus: player.bus, player, manager }, { track });
	assert.ok(streamInfo);
	assert.equal(streamInfo.remote, true);
	assert.equal(streamInfo.stream, undefined, "provideStream must NOT return a dummy PassThrough stream");
	assert.equal(typeof streamInfo.handle?.play, "function");

	await player.play(track);
	assert.equal(player.playbackMode, PlaybackMode.REMOTE);
	assert.ok(playerUpdates.some((p) => p.track?.encoded === "ENCODED_XYZ"));

	await player.destroy();
	await manager.destroy();
	assert.ok(gatewayPayloads.some((g) => g.payload.d.channel_id === null));
});
