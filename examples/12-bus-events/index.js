/**
 * 12-bus-events: Observe the Bus (`bus.on("*")`, `bus.onTrace`) and patch flows
 * with a real Discord Client and real YouTubePlugin.
 *
 * See ../README.md for how to run.
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager, code, exec, emit, isBusExecError } = require("ziplayer");
const { YouTubePlugin } = require("@ziplayer/plugin");

const VOICE_CHANNEL_ID = process.env.VOICE_CHANNEL_ID?.trim() || "1563498330582032529";
const TRACK_URL = process.env.TRACK_URL?.trim() || "https://www.youtube.com/watch?v=G8_FXwaiWJw";
const MAX_PLAY_WAIT_MS = 3 * 60 * 1000; // 3 minutes

const token = (process.env.DISCORD_TOKEN || process.env.TOKEN)?.trim();
if (!token) {
	console.error("[12-bus-events] Missing DISCORD_TOKEN in examples/12-bus-events/.env or root .env");
	process.exit(1);
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

// 1. Patch built-in `play.start` flow when creating PlayerManager
const manager = new PlayerManager({
	plugins: [new YouTubePlugin()],
	autoCleanup: true,
	traceLimit: 300,
	flows: {
		"play.start": (f) => {
			f.insertBefore(
				"track.load",
				code("demo.beforeLoad", {
					run: (ctx) => {
						console.log(`[FLOW:play.start] About to load track: ${ctx.state.track?.title ?? "unknown"}`);
					},
				}),
			);
			f.insertAfter("audio.play", exec("demo.auditPlayback", { optional: true }));
			f.configure("stream.get", { timeoutMs: 25_000 });
		},
	},
});

// 2. Patch `play.request` dynamically at runtime
const unpatchPlayRequest = manager.flows.patch("play.request", (f) => {
	f.insertAfter("queue.add", exec("demo.logQueued", { optional: true }));
	f.insertAfter(
		"queue.add",
		emit("demo.queuedAnnounced", (s) => ({
			title: s.track?.title ?? s.searchResult?.tracks?.[0]?.title ?? s.query,
			count: s.tracks?.length ?? (s.track ? 1 : 0),
		})),
	);
});

// Register custom bus handlers used by the patched flows
manager.bus.reg("demo.logQueued", (ctx) => {
	const title = ctx.input?.track?.title ?? ctx.input?.query ?? "unknown";
	console.log(`[BUS:HANDLER] demo.logQueued player=${ctx.playerId} title="${title}"`);
});

manager.bus.reg("demo.auditPlayback", (ctx) => {
	console.log(`[BUS:HANDLER] demo.auditPlayback player=${ctx.playerId} track="${ctx.input?.track?.title ?? "unknown"}"`);
});

// 3. Observe ALL bus events with `bus.on("*")`
manager.bus.on("*", (payload, meta) => {
	const summary = payload && typeof payload === "object" ? Object.keys(payload).join(",") : String(payload ?? "");
	console.log(`[BUS:*] #${meta.seq} type=${meta.type} player=${meta.playerId} source=${meta.source} keys=[${summary}]`);
});

// Also listen to the custom event emitted by our patched `play.request` flow
manager.bus.on("demo.queuedAnnounced", (payload, meta) => {
	console.log(`[BUS:CUSTOM_EVENT] #${meta.seq} player=${meta.playerId}`, payload);
});

// Observe execution traces (`exec` and `handler`)
manager.bus.onTrace((record) => {
	if (record.kind === "event") return; // already logged by `bus.on("*")`
	const owner = record.owner ? ` owner=${record.owner}` : "";
	const stage = record.stage ? ` stage=${record.stage}` : "";
	const err = record.error ? ` err="${record.error}"` : "";
	console.log(
		`[BUS:TRACE] #${record.seq} ${record.kind} ${record.name} status=${record.status} (${record.durationMs.toFixed(2)}ms)${owner}${stage}${err}`,
	);
});

manager.on("playerError", (player, error, track) => {
	console.error(`[PLAYER:ERROR] player=${player.id} track=${track?.title ?? "none"}:`, error);
});

manager.on("connectionError", (player, error) => {
	console.error(`[PLAYER:CONNECTION_ERROR] player=${player.id}:`, error);
});

async function shutdown(code = 0) {
	try {
		unpatchPlayRequest();
	} catch {}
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
		console.log("\n=== Patched `play.request` flow ===");
		console.log(manager.flows.describe("play.request"));
		console.log("\n=== Patched `play.start` flow ===");
		console.log(manager.flows.describe("play.start"));

		// Verify Bus timeout supervision via `bus.try`
		manager.bus.reg("demo.slowCheck", async () => {
			await new Promise((r) => setTimeout(r, 120));
			return "ok";
		});
		const timeoutCheck = await manager.bus.try("demo.slowCheck", null, { timeoutMs: 25 });
		if (!timeoutCheck.ok && isBusExecError(timeoutCheck.error)) {
			console.log(`[BUS:TEST] Timeout supervision caught ${timeoutCheck.error.code}: ${timeoutCheck.error.message}`);
		}

		// Fetch real voice channel and create player
		const channel = await client.channels.fetch(VOICE_CHANNEL_ID);
		if (!channel || !channel.isVoiceBased()) {
			throw new Error(`Channel ${VOICE_CHANNEL_ID} not found or is not a voice channel`);
		}
		console.log(
			`[DISCORD] Target voice channel: #${channel.name} (${channel.id}) in guild ${channel.guild.name} (${channel.guild.id})`,
		);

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

		// Connect to voice channel & play via real YouTubePlugin + patched flows
		await player.connect(channel);
		console.log(`[PLAYER] Connected to voice channel ${channel.id}`);

		const playResult = await player.play(TRACK_URL, { requestedBy: client.user.id });
		if (!playResult) {
			throw new Error(`Failed to start playback for ${TRACK_URL}`);
		}
		console.log(`[PLAYER] play() resolved: "${playResult.track.title}"`);

		await finished;

		console.log("\n=== Recent exec traces (`bus.recent`) ===");
		for (const rec of manager.bus.recent({ kind: "exec", limit: 10 })) {
			console.log(`- #${rec.seq} ${rec.name}: status=${rec.status} (${rec.durationMs.toFixed(2)}ms)`);
		}

		await shutdown(0);
	} catch (err) {
		console.error("[12-bus-events] Fatal error:", err);
		await shutdown(1);
	}
});

process.on("SIGINT", () => {
	console.log("\n[12-bus-events] Caught SIGINT, shutting down...");
	void shutdown(0);
});

client.login(token).catch((err) => {
	console.error("[12-bus-events] Discord login failed:", err);
	process.exit(1);
});
