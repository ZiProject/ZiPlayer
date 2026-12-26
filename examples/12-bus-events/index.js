/**
 * 12-bus-events: Observe the internal event bus (BUS_CHANNEL).
 * See ../README.md for how to run.
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager, BUS_CHANNEL } = require("ziplayer");
const { YouTubePlugin } = require("@ziplayer/plugin");

const VOICE_CHANNEL_ID = "1563498330582032529";
const TRACK_URL = "https://www.youtube.com/watch?v=G8_FXwaiWJw"; // Мой мармеладный
const MAX_PLAY_WAIT_MS = 3 * 60 * 1000; // 3 minutes

const token = process.env.DISCORD_TOKEN?.trim();
if (!token) {
	console.error("[busevnt] Missing DISCORD_TOKEN in examples/12-bus-events/.env");
	process.exit(1);
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const manager = new PlayerManager({
	plugins: [new YouTubePlugin()],
	autoCleanup: true,
});

// Monitor the Bus EventEmitter pool lifecycle
manager.bus.on(BUS_CHANNEL.status, (status) => {
	const ctrl = status.controller ? ` controller=${status.controller}` : "";
	const dur = status.durationMs !== undefined ? ` (${status.durationMs}ms)` : "";
	const msg = status.message ? ` msg="${status.message}"` : "";
	console.log(
		`[BUS:${status.phase.toUpperCase()}] type=${status.type} req=${status.requestId} player=${status.playerId}${ctrl}${dur}${msg}`,
	);
});

manager.bus.on(BUS_CHANNEL.event, ({ playerId, event }) => {
	console.log(`[BUS:EVENT] player=${playerId} event=${event.type}`);
});

manager.on("playerError", (player, error, track) => {
	console.error(`[PLAYER:ERROR] player=${player.id} track=${track?.title ?? "none"}:`, error);
});

manager.on("connectionError", (player, error) => {
	console.error(`[PLAYER:CONNECTION_ERROR] player=${player.id}:`, error);
});

async function shutdown(code = 0) {
	try {
		await manager.destroy();
	} catch {}
	try {
		client.destroy();
	} catch {}
	process.exit(code);
}

client.once("clientReady", async () => {
	console.log(`[DISCORD] Logged in as ${client.user.tag}`);

	try {
		// 1. Verify Bus supervision rejects unhandled requests after ackTimeoutMs
		console.log("[TEST] Dispatching unhandled command to verify Bus supervision rejection...");
		try {
			await manager.bus.dispatch("supervision-test", "demo.unhandled.command", { test: true }, { ackTimeoutMs: 80 });
		} catch (err) {
			console.log(`[TEST:OK] Bus rejected unhandled request as expected: ${err.name} (${err.reason}): ${err.message}`);
		}

		// 2. Fetch voice channel and create player
		const channel = await client.channels.fetch(VOICE_CHANNEL_ID);
		if (!channel || !channel.isVoiceBased()) {
			throw new Error(`Channel ${VOICE_CHANNEL_ID} not found or is not a voice channel`);
		}
		console.log(`[DISCORD] Target voice channel: #${channel.name} (${channel.id}) in guild ${channel.guild.name} (${channel.guild.id})`);

		const player = await manager.create(channel.guild.id, {
			leaveOnEnd: true,
			leaveOnEmpty: false,
			volume: 80,
			selfDeaf: true,
		});

		const finished = new Promise((resolve) => {
			let done = false;
			const finish = (reason) => {
				if (done) return;
				done = true;
				clearTimeout(timeoutTimer);
				console.log(`[DONE] ${reason}`);
				resolve();
			};

			const timeoutTimer = setTimeout(() => {
				finish(`Reached 3-minute wait limit (${MAX_PLAY_WAIT_MS}ms)`);
			}, MAX_PLAY_WAIT_MS);

			player.once("trackStart", (track) => {
				console.log(`[PLAYER:trackStart] Now playing: ${track.title} (${track.url})`);
			});

			player.once("trackEnd", (track) => {
				finish(`Track ended: ${track?.title ?? TRACK_URL}`);
			});

			player.once("queueEnd", () => {
				finish("Queue ended");
			});
		});

		// 3. Connect to voice channel via Bus
		await player.connect(channel);
		console.log(`[PLAYER] Connected to voice channel ${channel.id}`);

		// 4. Play track via Bus
		const playResult = await player.play(TRACK_URL, { requestedBy: client.user.id });
		if (!playResult) {
			throw new Error(`Failed to start playback for ${TRACK_URL}`);
		}
		console.log(`[PLAYER] play() resolved: "${playResult.track.title}"`);

		// 5. Wait until track finishes or 3 minutes elapse
		await finished;
		await shutdown(0);
	} catch (err) {
		console.error("[busevnt] Fatal error:", err);
		await shutdown(1);
	}
});

process.on("SIGINT", () => {
	console.log("\n[busevnt] Caught SIGINT, shutting down...");
	void shutdown(0);
});

client.login(token).catch((err) => {
	console.error("[busevnt] Discord login failed:", err);
	process.exit(1);
});
