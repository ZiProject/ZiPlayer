/**
 * 18-ai-autoplay-and-infinity: InfinityPlugin + AiAutoplayExtension + richPresenceExt.
 */
require("dotenv").config();
const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { SoundCloudPlugin, YouTubePlugin } = require("@ziplayer/plugin");
const { AiAutoplayExtension, richPresenceExt } = require("@ziplayer/extension");
const { InfinityPlugin } = require("@ziplayer/infinity");

const prefix = "!";

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.MessageContent,
	],
});

const extensions = [new AiAutoplayExtension(process.env.GEMINI_API_KEY)];

if (process.env.ENABLE_RPC === "true") {
	extensions.push(
		new richPresenceExt({
			activityType: "Listening",
			showTimeline: true,
			showThumbnail: true,
			idleDetails: "Waiting for music",
			idleState: "ZiPlayer",
		}),
	);
}

const manager = new PlayerManager({
	plugins: [new YouTubePlugin(), new SoundCloudPlugin(), new InfinityPlugin()],
	extensions,
});

manager.on("trackStart", (player, track) => {
	player.userdata?.channel?.send(`▶ Started playing: **${track.title}** (${track.source || "unknown"})`).catch(() => {});
});

manager.on("trackAdd", (player, track) => {
	player.userdata?.channel?.send(`✅ Added to queue: **${track.title}**`).catch(() => {});
});

manager.on("playerError", (player, error) => {
	console.error("[playerError]", error);
	player.userdata?.channel?.send(`❌ Error: ${error?.message || error}`).catch(() => {});
});

client.on("clientReady", () => {
	console.log(`Logged in as ${client.user.tag}`);
});

client.on("messageCreate", async (message) => {
	if (message.author.bot || !message.guild || !message.content.startsWith(prefix)) return;
	const args = message.content.slice(prefix.length).trim().split(/\s+/);
	const command = args.shift()?.toLowerCase();

	if (command === "play" || command === "ai") {
		if (!args[0]) return message.channel.send(`❌ Usage: \`!${command} <query or URL>\``);
		if (!message.member.voice.channel) return message.channel.send("❌ Join a voice channel first.");

		const query = command === "ai" ? `ai:${args.join(" ")}` : args.join(" ");
		const ok = await manager.play(message.member.voice.channel, query, {
			userdata: { channel: message.channel },
			selfDeaf: true,
		});
		if (!ok) return message.channel.send("❌ No playable track found.");
		return;
	}

	const player = manager.get(message.guild.id);
	if (!player) return message.channel.send("❌ No active player.");

	if (command === "autoplay") {
		const enabled = !player.queue.autoPlay();
		player.queue.autoPlay(enabled);
		return message.channel.send(`🤖 | AI Autoplay is now **${enabled ? "Enabled" : "Disabled"}**`);
	}
	if (command === "skip") {
		await player.skip();
		return message.channel.send("⏭ Skipped.");
	}
	if (command === "queue") {
		const list = player.upcomingTracks
			.slice(0, 10)
			.map((t, i) => `${i + 1}. ${t.title}`)
			.join("\n");
		return message.channel.send(`**Current:** ${player.currentTrack?.title || "None"}\n\n**Queue:**\n${list || "Empty"}`);
	}
	if (command === "np") {
		return message.channel.send(`▶ **${player.currentTrack?.title || "None"}**\n${player.getProgressBar()}`);
	}
	if (command === "stop") {
		await player.stop();
		return message.channel.send("⏹ Stopped playback.");
	}
});

client.login(process.env.DISCORD_TOKEN);
