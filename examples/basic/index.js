const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { YouTubePlugin } = require("@ziplayer/plugin");

const VOICE_CHANNEL_ID = "1504721560156766307";
const TEST_URLS = [
	"https://m.youtube.com/watch?v=nZIcLDZQW6E&list=PLFG6Cn0qQdxs&pp=8AUB0gcJCZEGa94AFGB0",
	"https://www.youtube.com/live/rFZHOHl-L8A",
];

if (!process.env.DISCORD_TOKEN) {
	console.error("Missing DISCORD_TOKEN in examples/basic/.env");
	process.exit(1);
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const manager = new PlayerManager({
	plugins: [new YouTubePlugin()],
});

manager.on("queueAdd", (_plr, track) => {
	console.log(`[queueAdd] ${track.title} (${track.url})`);
});

manager.on("trackStart", (_plr, track) => {
	console.log(`[trackStart] ${track.title} | isLive=${track.isLive} | duration=${track.duration} | url=${track.url}`);
});

manager.on("playerError", (_plr, error) => {
	console.error("[playerError]", error);
});

function waitForTrackStart(targetTitleOrUrl, timeoutMs = 30000) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			manager.off("trackStart", onStart);
			manager.off("playerError", onError);
			reject(new Error(`Timed out waiting for trackStart (${targetTitleOrUrl})`));
		}, timeoutMs);

		function onStart(_plr, track) {
			clearTimeout(timer);
			manager.off("trackStart", onStart);
			manager.off("playerError", onError);
			resolve(track);
		}

		function onError(_plr, err) {
			clearTimeout(timer);
			manager.off("trackStart", onStart);
			manager.off("playerError", onError);
			reject(err instanceof Error ? err : new Error(String(err)));
		}

		manager.on("trackStart", onStart);
		manager.on("playerError", onError);
	});
}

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

		// 1. Test m.youtube.com + playlist URL
		console.log(`\n--- Testing URL 1: ${TEST_URLS[0]} ---`);
		const wait1 = waitForTrackStart(TEST_URLS[0]);
		const ok1 = await player.play(TEST_URLS[0], client.user.id);
		console.log("player.play(URL 1) returned:", ok1);
		if (!ok1) throw new Error("player.play failed for URL 1");
		const track1 = await wait1;
		console.log("URL 1 playing:", track1.title);
		await new Promise((r) => setTimeout(r, 5000));

		// Clear remaining playlist tracks and test live stream URL
		player.queue.clear();

		// 2. Test youtube.com/live/... URL
		console.log(`\n--- Testing URL 2: ${TEST_URLS[1]} ---`);
		const wait2 = waitForTrackStart(TEST_URLS[1]);
		const ok2 = await player.play(TEST_URLS[1], client.user.id);
		console.log("player.play(URL 2) returned:", ok2);
		if (!ok2) throw new Error("player.play failed for URL 2");
		await player.skip();
		const track2 = await wait2;
		console.log("URL 2 playing:", track2.title);
		await new Promise((r) => setTimeout(r, 5000));

		console.log("\nBoth URLs played successfully! Disconnecting...");
		player.destroy();
		client.destroy();
		process.exit(0);
	} catch (err) {
		console.error("Test failed:", err);
		client.destroy();
		process.exit(1);
	}
});

client.login(process.env.DISCORD_TOKEN);
