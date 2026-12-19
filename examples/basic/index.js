const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { YouTubePlugin, SoundCloudPlugin } = require("@ziplayer/plugin");

const VOICE_CHANNEL_ID = "1504721560156766307";
const TEST_URL = "https://www.youtube.com/watch?v=G8_FXwaiWJw";
const PREFIX = "!";
const savedSessions = new Map();

if (!process.env.DISCORD_TOKEN) {
	console.error("Missing DISCORD_TOKEN in examples/basic/.env");
	process.exit(1);
}

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.MessageContent,
	],
});

const manager = new PlayerManager({
	plugins: [new YouTubePlugin({ debug: (...args) => console.log("[YT-DEBUG]", ...args) }), new SoundCloudPlugin()],
	debugLevel: "time",
});

let terminatedReason = null;

function formatTrack(track) {
	return track ? `**${track.title}**${track.url ? ` <${track.url}>` : ""}` : "none";
}

function parseNumber(value, name) {
	if (value === undefined || value === null || value === "") throw new Error(`Missing ${name}`);
	const number = Number(value);
	if (!Number.isFinite(number)) throw new Error(`${name} must be a number`);
	return number;
}

async function getOrCreateGuildPlayer(message) {
	const existing = manager.get(message.guild.id);
	if (existing) {
		if (!existing.connection) await existing.connect(message.member.voice.channel);
		return existing;
	}
	const channel = message.member?.voice?.channel;
	if (!channel) throw new Error("You must be in a voice channel");
	const player = await manager.create(message.guild.id, {
		userdata: { channel: message.channel },
		leaveOnEnd: false,
		leaveOnEmpty: false,
	});
	await player.connect(channel);
	return player;
}

const COMMANDS = [
	"join/connect",
	"play <query>",
	"playnext",
	"pause",
	"resume",
	"stop",
	"skip",
	"previous",
	"seek <ms>",
	"volume [0-100]",
	"loop <off|track|queue>",
	"shuffle",
	"insert [index]",
	"remove <index>",
	"clearqueue",
	"disconnect",
	"search <query>",
	"status",
	"time",
	"progress",
	"save-session",
	"restore-session",
	"change-id <id>",
	"subscribe <guildId>",
	"unsubscribe [reason]",
	"forward-health",
	"remove-plugin <name>",
	"detach-extension <name>",
	"set-will-next",
	"exit-remote",
	"destroy",
	"autoplay [on|off]",
	"save-audio [filename]",
	"save-video [filename]",
	"get-state",
	"disconnect-web <id>",
	"outputs",
	"player-id",
	"filters",
	"previous-tracks",
	"queue",
	"current",
	"playback-mode",
	"add-plugin <youtube|soundcloud>",
	"manager-search <query>",
	"manager-stats",
	"manager-has <guildId>",
	"manager-get <guildId>",
	"manager-change-id <oldId> <newId>",
	"manager-destroy [guildId]",
];

async function handleCommand(message) {
	if (message.author.bot || !message.guild || !message.content.startsWith(PREFIX)) return;
	const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
	const command = args.shift()?.toLowerCase();
	if (!command) return;

	try {
		if (command === "help" || command === "commands") {
			return message.channel.send(`Commands:\n${COMMANDS.map((entry) => `!${entry}`).join("\n")}`);
		}

		if (command === "join" || command === "connect") {
			const player = await getOrCreateGuildPlayer(message);
			return message.channel.send(`Joined **${player.connection?.joinConfig?.channelId ? "voice" : "the voice channel"}**.`);
		}

		if (command === "manager-search") {
			const query = args.join(" ").trim();
			if (!query) throw new Error("Missing search query");
			const result = await manager.search(query, { requestedBy: message.author.id });
			if (!result.tracks.length) return message.channel.send(`No results for **${query}**.`);
			return message.channel.send(
				result.tracks
					.slice(0, 10)
					.map((track, index) => `${index + 1}. ${track.title}`)
					.join("\n"),
			);
		}
		if (command === "manager-stats") {
			return message.channel.send(`\`\`\`json\n${JSON.stringify(manager.getStats(), null, 2)}\n\`\`\``);
		}
		if (command === "manager-has") {
			if (!args[0]) throw new Error("Missing guild or player ID");
			return message.channel.send(`Player exists: **${manager.has(args[0])}**`);
		}
		if (command === "manager-get") {
			if (!args[0]) throw new Error("Missing guild or player ID");
			const target = manager.get(args[0]);
			return message.channel.send(target ? `Found player **${target.id}**.` : "Player not found.");
		}
		if (command === "manager-change-id") {
			if (!args[0] || !args[1]) throw new Error("Usage: !manager-change-id <oldId> <newId>");
			const target = manager.changePlayerId(args[0], args[1]);
			return message.channel.send(`Manager player ID changed to **${target.id}**.`);
		}
		if (command === "manager-destroy") {
			if (args[0]) {
				await manager.destroy(args[0]);
				return message.channel.send(`Destroyed player **${args[0]}**.`);
			}
			await manager.destroy();
			return message.channel.send("Disposed the player manager.");
		}

		const player = manager.get(message.guild.id);
		if (!player) return message.channel.send("Use `!join` first.");

		switch (command) {
			case "player-id":
				return message.channel.send(`Player ID: **${player.id}**`);
			case "filters":
				return message.channel.send(
					player.hasFilters ? player.filters.map((filter) => filter.name).join(", ") : "No filters active.",
				);
			case "has-filters":
				return message.channel.send(`Has filters: **${player.hasFilters}**`);
			case "previous-tracks":
				return message.channel.send(
					player.previousTracks.length ?
						player.previousTracks.map((track, index) => `${index + 1}. ${formatTrack(track)}`).join("\n")
					:	"No previous tracks.",
				);
			case "queue":
				return message.channel.send(
					player.queue.tracks.length ?
						player.queue.tracks.map((track, index) => `${index}. ${formatTrack(track)}`).join("\n")
					:	"Queue is empty.",
				);
			case "current":
				return message.channel.send(`Current: ${formatTrack(player.queue.currentTrack)}`);
			case "playback-mode":
				return message.channel.send(`Playback mode: **${player.playbackMode}**`);
			case "add-plugin": {
				const pluginName = args[0]?.toLowerCase();
				const plugin =
					pluginName === "youtube" ? new YouTubePlugin()
					: pluginName === "soundcloud" ? new SoundCloudPlugin()
					: null;
				if (!plugin) throw new Error("Plugin must be youtube or soundcloud");
				player.addPlugin(plugin);
				return message.channel.send(`Added plugin **${plugin.name}**.`);
			}
			case "play": {
				const query = args.join(" ").trim();
				if (!query) return message.channel.send("Usage: `!play <song or URL>`");
				const result = await player.play(query, { requestedBy: message.author.id });
				return message.channel.send(result.track ? `Playing/queued ${formatTrack(result.track)}` : `No result for **${query}**`);
			}
			case "playnext":
				return message.channel.send((await player.playNext()) ? "Started the next track." : "No track to play.");
			case "pause":
				return message.channel.send((await player.pause()) ? "Paused." : "Already paused.");
			case "resume":
				return message.channel.send((await player.resume()) ? "Resumed." : "Already playing.");
			case "stop":
				await player.stop();
				return message.channel.send("Stopped and cleared the queue.");
			case "skip": {
				const track = await player.skip();
				return message.channel.send(track ? `Skipped; now playing ${formatTrack(track)}.` : "Queue ended.");
			}
			case "previous": {
				const track = await player.previous();
				return message.channel.send(track ? `Moved to ${formatTrack(track)}.` : "No previous track.");
			}
			case "seek":
				return message.channel.send(
					(await player.seek(parseNumber(args[0], "position (milliseconds)"))) ? "Seeked." : "Cannot seek this track.",
				);
			case "volume":
			case "vol": {
				if (!args.length) return message.channel.send(`Volume: **${player.volume}%**`);
				const volume = parseNumber(args[0], "volume");
				if (volume < 0 || volume > 100) throw new Error("Volume must be between 0 and 100");
				return message.channel.send(player.setVolume(volume) ? `Volume set to **${volume}%**.` : "Could not set volume.");
			}
			case "loop": {
				const mode = args[0]?.toLowerCase();
				if (!["off", "track", "queue"].includes(mode)) throw new Error("Loop mode must be off, track, or queue");
				return message.channel.send(`Loop mode: **${await player.loop(mode)}**`);
			}
			case "shuffle":
				await player.shuffle();
				return message.channel.send("Queue shuffled.");
			case "insert": {
				const index = args.length ? parseNumber(args[0], "index") : undefined;
				if (!player.queue.currentTrack) throw new Error("No current track");
				const position = await player.insert(player.queue.currentTrack, index === undefined ? undefined : Math.trunc(index));
				return message.channel.send(`Inserted current track at queue position **${position}**.`);
			}
			case "remove":
			case "rem": {
				const index = parseNumber(args[0], "index");
				const track = await player.remove(Math.trunc(index));
				return message.channel.send(track ? `Removed ${formatTrack(track)}.` : "No track at that index.");
			}
			case "clearqueue":
			case "clear":
				await player.clearQueue();
				return message.channel.send("Queue cleared.");
			case "disconnect":
			case "leave":
				await player.disconnect();
				return message.channel.send("Disconnected from voice.");
			case "search": {
				const query = args.join(" ").trim();
				if (!query) throw new Error("Missing search query");
				const result = await player.search(query, { requestedBy: message.author.id });
				if (!result.tracks.length) return message.channel.send(`No results for **${query}**.`);
				const lines = result.tracks.slice(0, 10).map((track, index) => `${index + 1}. ${track.title}`);
				return message.channel.send(lines.join("\n"));
			}
			case "status":
			case "state":
				return message.channel.send(
					[
						`Playing: **${player.isPlaying}**`,
						`Paused: **${player.isPaused}**`,
						`Volume: **${player.volume}%**`,
						`Loop: **${player.queue.loopMode}**`,
						`Autoplay: **${player.queue.autoPlay}**`,
						`Queue size: **${player.queue.size}**`,
						`Current: ${formatTrack(player.queue.currentTrack)}`,
					].join("\n"),
				);
			case "time": {
				const time = player.getTime();
				return message.channel.send(`${time.formattedCurrent} / ${time.formattedTotal}`);
			}
			case "progress":
				return message.channel.send(player.getProgressBar({ size: 16, showPercentage: true }));
			case "save-session":
				savedSessions.set(message.guild.id, player.saveSession());
				return message.channel.send("Saved the current player session.");
			case "restore-session": {
				const session = savedSessions.get(message.guild.id);
				if (!session) throw new Error("No saved session for this guild");
				await player.restoreState(session);
				return message.channel.send("Restored the saved player session.");
			}
			case "change-player-id":
			case "change-id":
				if (!args[0]) throw new Error("Missing player ID");
				player.changePlayerId(args[0]);
				return message.channel.send(`Player ID changed to **${args[0]}**.`);
			case "subscribe":
				if (!args[0]) throw new Error("Missing leader guild ID");
				return message.channel.send(
					(await player.subscribeTo(args[0])) ? "Subscribed to forward stream." : "Could not subscribe.",
				);
			case "unsubscribe":
				await player.unsubscribeForward(args.join(" ") || undefined);
				return message.channel.send("Unsubscribed from forward stream.");
			case "forward-health":
				return message.channel.send(`\`\`\`json\n${JSON.stringify(player.getForwardHealthStatus(), null, 2)}\n\`\`\``);
			case "remove-plugin": {
				if (!args[0]) throw new Error("Missing plugin name");
				return message.channel.send(player.removePlugin(args[0]) ? `Removed plugin **${args[0]}**.` : "Plugin not found.");
			}
			case "detach-extension": {
				if (!args[0]) throw new Error("Missing extension name");
				await player.detachExtension(args[0]);
				return message.channel.send(`Detached extension **${args[0]}**.`);
			}
			case "set-will-next":
				player.setWillNext(player.queue.currentTrack);
				return message.channel.send(`Set will-next to ${formatTrack(player.queue.currentTrack)}.`);
			case "exit-remote":
				await player.exitRemoteMode();
				return message.channel.send("Exited remote mode.");
			case "destroy":
				await player.destroy();
				savedSessions.delete(message.guild.id);
				return message.channel.send("Destroyed the player.");
			case "autoplay":
			case "auto-play":
			case "auto": {
				if (!args.length) return message.channel.send(`Autoplay: **${player.queue.autoPlay}**`);
				const enabled = ["on", "true", "enabled", "1"].includes(args[0].toLowerCase());
				player.queue.autoPlay = enabled;
				return message.channel.send(`Autoplay: **${enabled}**`);
			}
			case "save-audio": {
				if (!player.queue.currentTrack) throw new Error("No current track");
				const result = await player.saveAudio(player.queue.currentTrack, { filename: args.join(" ").trim() || undefined });
				return message.channel.send(`Saved audio: \`${JSON.stringify(result)}\``);
			}
			case "save-video": {
				if (!player.queue.currentTrack) throw new Error("No current track");
				const result = await player.saveVideo(player.queue.currentTrack, { filename: args.join(" ").trim() || undefined });
				return message.channel.send(`Saved video: \`${JSON.stringify(result)}\``);
			}
			case "serializable-state":
			case "get-state":
				return message.channel.send(`\`\`\`json\n${JSON.stringify(player.getSerializableState(), null, 2)}\n\`\`\``);
			case "disconnect-web": {
				if (!args[0]) throw new Error("Missing WebAudio subscriber ID");
				return message.channel.send(
					(await player.disconnectWebAudio(args[0])) ? "Disconnected WebAudio subscriber." : "Subscriber not found.",
				);
			}
			case "outputs":
				return message.channel.send(`WebAudio subscribers: **${player.getWebAudioSubscribers().length}**`);
			default:
				return message.channel.send(`Unknown command. Use \`!help\`.`);
		}
	} catch (error) {
		console.error(`[${message.guild.id}] command error:`, error);
		return message.channel.send(`Error: ${error?.message || String(error)}`);
	}
}

client.on("messageCreate", handleCommand);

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

const managerEvents = [
	"willPlay",
	"connectionError",
	"volumeChange",
	"queueAdd",
	"queueAddList",
	"queueRemove",
	"playerPause",
	"playerResume",
	"playerStop",
	"ttsStart",
	"ttsEnd",
	"filterApplied",
	"filterRemoved",
	"filtersCleared",
	"lyricsCreate",
	"lyricsChange",
	"voiceCreate",
	"stats",
	"streamError",
	"forwardModeStart",
	"forwardModeEnd",
	"seek",
	"trackStuck",
	"playerIdChange",
];

for (const eventName of managerEvents) {
	manager.on(eventName, (...args) => {
		const first = args[0];
		const player = first && typeof first === "object" && "userdata" in first ? first : null;
		const payload = args
			.map((value) => {
				if (value instanceof Error) return value.message;
				if (typeof value === "object") {
					try {
						return JSON.stringify(value);
					} catch {
						return "[unserializable]";
					}
				}
				return String(value);
			})
			.join(" | ");

		console.log(`[${new Date().toISOString()}] [${eventName}] ${payload}`);

		if (player?.userdata?.channel?.send && eventName !== "stats") {
			const text = payload ? payload.slice(0, 1500) : eventName;
			void player.userdata.channel.send(`[${eventName}] ${text}`).catch((error) => {
				console.error(`[${eventName}] Could not send event notification:`, error);
			});
		}
	});
}

process.on("uncaughtException", (err) => {
	console.error(`[${new Date().toISOString()}] [uncaughtException]`, err);
});

process.on("unhandledRejection", (err) => {
	console.error(`[${new Date().toISOString()}] [unhandledRejection]`, err);
});

client.once("clientReady", async () => {
	console.log(`Logged in as ${client.user.tag}`);

	// try {
	// 	const channel = await client.channels.fetch(VOICE_CHANNEL_ID);
	// 	if (!channel || !channel.isVoiceBased()) {
	// 		throw new Error(`Channel ${VOICE_CHANNEL_ID} not found or is not a voice channel`);
	// 	}

	// 	const player = await manager.create(channel.guildId, {
	// 		leaveOnEnd: false,
	// 		leaveOnEmpty: false,
	// 	});

	// 	await player.connect(channel);
	// 	console.log(`Connected to voice channel ${channel.name} (${channel.id})`);

	// 	const startTime = Date.now();
	// 	const ok = await player.play(TEST_URL, client.user.id);
	// 	console.log("player.play returned:", Boolean(ok));
	// 	if (!ok) throw new Error("player.play returned false");

	// 	const interval = setInterval(() => {
	// 		const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
	// 		const rssMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
	// 		const connStatus = player.connection?.state?.status ?? "unknown";
	// 		const current = player.queue?.currentTrack?.title ?? player.queue?.current?.title ?? "none";
	// 		console.log(
	// 			`[${new Date().toISOString()}] [heartbeat +${elapsedSec}s] conn=${connStatus} | rss=${rssMb}MB | current=${current} | terminated=${terminatedReason}`,
	// 		);
	// 		// if (terminatedReason) {
	// 		// 	clearInterval(interval);
	// 		// 	player.destroy();
	// 		// 	client.destroy();
	// 		// 	process.exit(1);
	// 		// }
	// 	}, 15_000);

	// 	// const stopMonitoring = () => {
	// 	// 	clearInterval(interval);
	// 	// 	const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
	// 	// 	console.log(
	// 	// 		`\n[${new Date().toISOString()}] Monitoring finished after ${elapsedSec}s. terminatedReason=${terminatedReason}`,
	// 	// 	);
	// 	// 	player.destroy();
	// 	// 	client.destroy();
	// 	// 	process.exit(terminatedReason ? 1 : 0);
	// 	// };

	// 	// manager.on("trackEnd", stopMonitoring);
	// } catch (err) {
	// 	console.error("Test failed:", err);
	// 	client.destroy();
	// 	process.exit(1);
	// }
});

client.login(process.env.DISCORD_TOKEN);
