/**
 * 17-smart-audio-pipeline: Preload, Crossfade, Smart Transition,
 * Loudness Normalization, Anti-Stuck, and Track Middleware.
 */
require("dotenv").config();
const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { SoundCloudPlugin, SpotifyPlugin, YouTubePlugin } = require("@ziplayer/plugin");

const prefix = "!";

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.MessageContent,
	],
});

/**
 * Clean up common noisy YouTube/SoundCloud suffixes before a track is queued.
 */
function cleanTitleMiddleware(track, ctx) {
	if (!track?.title) return track;
	const cleaned = track.title.replace(/\s*[\(\[](Official\s*(Music\s*)?Video|Official\s*Audio|Lyrics?|HD|4K)[\)\]]/gi, "").trim();
	if (cleaned && cleaned !== track.title) {
		console.log(`[middleware:${ctx.playerId}] Renamed "${track.title}" -> "${cleaned}"`);
		return { ...track, title: cleaned };
	}
	return track;
}

const manager = new PlayerManager({
	plugins: [new SoundCloudPlugin(), new YouTubePlugin(), new SpotifyPlugin()],
	enableSearchCache: true,
	trackMiddleware: [cleanTitleMiddleware],
});

const PIPELINE_OPTIONS = {
	selfDeaf: true,
	preload: {
		enabled: true,
		autoDisableInLowPerformance: true,
	},
	crossfade: {
		enabled: true,
		durationMs: 3000,
		autoDisableInLowPerformance: true,
	},
	smartTransition: {
		enabled: true,
		genreAware: true,
		beatAlign: true,
		baseDurationMs: 2500,
		minDurationMs: 1200,
		maxDurationMs: 5000,
	},
	loudnessNormalization: {
		enabled: true,
		targetLUFS: -14,
		maxBoostDb: 6,
		maxCutDb: 12,
		limiterCeiling: 0.95,
		autoDisableInLowPerformance: true,
	},
	antiStuck: {
		enabled: true,
		maxRetries: 3,
		retryDelayMs: 1500,
		stuckTimeoutMs: 10000,
		reusePreloadFirst: true,
		reduceQualityOnRetry: true,
	},
};

manager.on("trackStart", (player, track) => {
	player.userdata?.channel?.send(`▶ Now playing: **${track.title}**`).catch(() => {});
});

manager.on("trackAdd", (player, track) => {
	player.userdata?.channel?.send(`✅ Queued: **${track.title}**`).catch(() => {});
});

manager.on("playerError", (player, error, track) => {
	console.error("[playerError]", track?.title, error);
	player.userdata?.channel
		?.send(`⚠ Recovery/error on **${track?.title || "track"}**: ${error?.message || error}`)
		.catch(() => {});
});

client.on("clientReady", () => {
	console.log(`Logged in as ${client.user.tag}`);
});

client.on("messageCreate", async (message) => {
	if (message.author.bot || !message.guild || !message.content.startsWith(prefix)) return;
	const args = message.content.slice(prefix.length).trim().split(/\s+/);
	const command = args.shift()?.toLowerCase();

	if (command === "play") {
		if (!args[0]) return message.channel.send("❌ Provide a song name or URL.");
		if (!message.member.voice.channel) return message.channel.send("❌ Join a voice channel first.");

		const ok = await manager.play(message.member.voice.channel, args.join(" "), {
			...PIPELINE_OPTIONS,
			userdata: { channel: message.channel },
		});
		if (!ok) return message.channel.send("❌ Could not find or play that track.");
		return;
	}

	const player = manager.get(message.guild.id);
	if (!player) return message.channel.send("❌ No active player in this server.");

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
	if (command === "status") {
		const time = player.getTime();
		return message.channel.send(
			[
				`**Track:** ${player.currentTrack?.title || "None"} (${time.formattedCurrent} / ${time.formattedTotal})`,
				`**Volume:** ${player.volume}% | **Upcoming:** ${player.upcomingTracks.length}`,
				`**Pipeline:** preload=${PIPELINE_OPTIONS.preload.enabled}, crossfade=${PIPELINE_OPTIONS.crossfade.durationMs}ms, smartTransition=${PIPELINE_OPTIONS.smartTransition.enabled}, loudness=${PIPELINE_OPTIONS.loudnessNormalization.targetLUFS} LUFS, antiStuck=${PIPELINE_OPTIONS.antiStuck.enabled}`,
			].join("\n"),
		);
	}
	if (command === "stop") {
		await player.stop();
		return message.channel.send("⏹ Stopped and cleared queue.");
	}
	if (command === "leave") {
		await player.destroy();
		return message.channel.send("👋 Disconnected.");
	}
});

client.login(process.env.DISCORD_TOKEN);
