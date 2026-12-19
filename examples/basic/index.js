const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { YouTubePlugin, SoundCloudPlugin } = require("@ziplayer/plugin");

const VOICE_CHANNEL_ID = "1504721560156766307";
const TEST_URL =
	"https://soundcloud.com/ly-khanh-851920777/nh-i-b-n-remix?si=395b8bae321141c8a94b6855f8bfeb97&utm_source=clipboard&utm_medium=text&utm_campaign=social_sharing";

if (!process.env.DISCORD_TOKEN) {
	console.error("Missing DISCORD_TOKEN in examples/basic/.env");
	process.exit(1);
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const manager = new PlayerManager({
	plugins: [
		// new YouTubePlugin({ debug: (...args) => console.log("[YT-DEBUG]", ...args) })
		new SoundCloudPlugin(),
	],
	debugLevel: "time",
});

let terminatedReason = null;

manager.on("trackStart", (_plr, track) => {
	console.log(
		`[${new Date().toISOString()}] [trackStart] ${track.title} | duration=${track.duration}ms | isLive=${track.isLive}`,
	);
});

manager.on("trackEnd", (_plr, track, reason) => {
	console.log(`[${new Date().toISOString()}] [trackEnd] ${track?.title} | reason=${reason}`);
	terminatedReason = `trackEnd (${reason})`;
});

manager.on("queueEnd", () => {
	console.log(`[${new Date().toISOString()}] [queueEnd]`);
	if (!terminatedReason) terminatedReason = "queueEnd";
});

manager.on("playerError", (_plr, error) => {
	console.error(`[${new Date().toISOString()}] [playerError]`, error);
	terminatedReason = `playerError: ${error?.message || error}`;
});

manager.on("playerDestroy", (_plr, reason) => {
	console.log(`[${new Date().toISOString()}] [playerDestroy] reason=${reason}`);
	if (!terminatedReason) terminatedReason = `playerDestroy (${reason})`;
});

manager.on("debug", console.log);

process.on("uncaughtException", (err) => {
	console.error(`[${new Date().toISOString()}] [uncaughtException]`, err);
});

process.on("unhandledRejection", (err) => {
	console.error(`[${new Date().toISOString()}] [unhandledRejection]`, err);
});

client.once("clientReady", async () => {
	console.log(`Logged in as ${client.user.tag}`);

	try {
		const channel = await client.channels.fetch(VOICE_CHANNEL_ID);
		if (!channel || !channel.isVoiceBased()) {
			throw new Error(`Channel ${VOICE_CHANNEL_ID} not found or is not a voice channel`);
		}

		const player = await manager.create(channel.guildId, {
			leaveOnEnd: false,
			leaveOnEmpty: false,
		});

		await player.connect(channel);
		console.log(`Connected to voice channel ${channel.name} (${channel.id})`);

		const startTime = Date.now();
		const ok = await player.play(TEST_URL, client.user.id);
		console.log("player.play returned:", Boolean(ok));
		if (!ok) throw new Error("player.play returned false");

		const interval = setInterval(() => {
			const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
			const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
			const connStatus = player.connection?.state?.status ?? "unknown";
			const current = player.queue?.currentTrack?.title ?? player.queue?.current?.title ?? "none";
			console.log(
				`[${new Date().toISOString()}] [heartbeat +${elapsedSec}s] conn=${connStatus} | rss=${rssMb}MB | current=${current} | terminated=${terminatedReason}`,
			);
			// if (terminatedReason) {
			// 	clearInterval(interval);
			// 	player.destroy();
			// 	client.destroy();
			// 	process.exit(1);
			// }
		}, 15_000);

		// const stopMonitoring = () => {
		// 	clearInterval(interval);
		// 	const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
		// 	console.log(
		// 		`\n[${new Date().toISOString()}] Monitoring finished after ${elapsedSec}s. terminatedReason=${terminatedReason}`,
		// 	);
		// 	player.destroy();
		// 	client.destroy();
		// 	process.exit(terminatedReason ? 1 : 0);
		// };

		// manager.on("trackEnd", stopMonitoring);
	} catch (err) {
		console.error("Test failed:", err);
		client.destroy();
		process.exit(1);
	}
});

client.login(process.env.DISCORD_TOKEN);
