/**
 * 03-full-commands: Most of the player and manager API as chat commands: queue, filters, seek, loop, plugins, lyrics.
 * See ../README.md for how to run.
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { Client, GatewayIntentBits } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { YouTubePlugin, SoundCloudPlugin, TTSPlugin } = require("@ziplayer/plugin");
const { lyricsExt } = require("@ziplayer/extension");

const PREFIX = "!";
const savedSessions = new Map();

if (!process.env.DISCORD_TOKEN) {
	console.error("Missing DISCORD_TOKEN in examples/03-full-commands/.env");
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

const lyrics = new lyricsExt(null, {
	provider: "lrclib",
	includeSynced: true,
	autoFetchOnTrackStart: true,
	sanitizeTitle: true,
});

const manager = new PlayerManager({
	plugins: [new YouTubePlugin(), new SoundCloudPlugin(), new TTSPlugin()],
	extensions: [lyrics],
	debugLevel: "time",
});

const liveLyricsMessages = new Map();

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
		userdata: { channel: message.channel, liveLyrics: true },
		extensions: ["lyricsExt"],
		leaveOnEnd: false,
		leaveOnEmpty: false,
		tts: {
			mode: "priority",
		},
		crossfade: {
			enabled: true,
			duration: 5000,
		},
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
	"volume [0-200]",
	"loop <off|track|queue>",
	"shuffle",
	"insert [index]",
	"remove <index>",
	"clearqueue",
	"disconnect",
	"search <query>",
	"lyrics [query]",
	"lyrics-live [on|off]",
	"status",
	"time",
	"progress",
	"save-session",
	"restore-session",
	"change-id <id>",
	"subscribe <guildId>",
	"unsubscribe [reason]",
	"forward-health",
	"add-plugin <youtube|soundcloud>",
	"remove-plugin <name>",
	"attach-extension <lyricsExt>",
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
	"filter [available|add|remove|toggle|set|clear] [names...]",
	"previous-tracks",
	"queue",
	"current",
	"playback-mode",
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

		const player = await getOrCreateGuildPlayer(message);
		if (!player) return message.channel.send("Use `!join` first.");

		switch (command) {
			case "player-id":
				return message.channel.send(`Player ID: **${player.id}**`);
			case "filters":
				return message.channel.send(
					player.filter.isEmpty ?
						"No filters active."
					:	`Active filters (${player.filter.size}): ${player.filter.active.map((filter) => filter.name).join(", ")}`,
				);
			case "has-filters":
				return message.channel.send(`Has filters: **${!player.filter.isEmpty}**`);
			case "filter": {
				const sub = args[0]?.toLowerCase();
				const available = player.filter.available();
				if (!sub || sub === "list") {
					const active = player.filter.active.map((f) => f.name);
					return message.channel.send(
						`Active: ${active.length ? active.join(", ") : "none"}\nAvailable: ${available.join(", ")}`,
					);
				}
				if (sub === "available") {
					return message.channel.send(`Available filters: ${available.join(", ")}`);
				}
				if (sub === "clear") {
					await player.filter.clear();
					return message.channel.send("Cleared all filters.");
				}
				if (sub === "add") {
					const name = args[1];
					if (!name) throw new Error("Usage: !filter add <name>");
					await player.filter.add(name);
					return message.channel.send(`Filters: ${player.filter.active.map((f) => f.name).join(", ") || "none"}`);
				}
				if (sub === "remove") {
					const name = args[1];
					if (!name) throw new Error("Usage: !filter remove <name>");
					await player.filter.remove(name);
					return message.channel.send(`Filters: ${player.filter.active.map((f) => f.name).join(", ") || "none"}`);
				}
				if (sub === "toggle") {
					const name = args[1];
					if (!name) throw new Error("Usage: !filter toggle <name>");
					await player.filter.toggle(name);
					return message.channel.send(`Filters: ${player.filter.active.map((f) => f.name).join(", ") || "none"}`);
				}
				if (sub === "set") {
					const names = args
						.slice(1)
						.flatMap((v) => v.split(","))
						.map((v) => v.trim())
						.filter(Boolean);
					await player.filter.set(names);
					return message.channel.send(`Filters: ${player.filter.active.map((f) => f.name).join(", ") || "none"}`);
				}
				await player.filter.toggle(sub);
				return message.channel.send(`Filters: ${player.filter.active.map((f) => f.name).join(", ") || "none"}`);
			}
			case "previous-tracks":
				return message.channel.send(
					player.previousTracks.length ?
						player.previousTracks.map((track, index) => `${index + 1}. ${formatTrack(track)}`).join("\n")
					:	"No previous tracks.",
				);
			case "queue":
				return message.channel.send(
					player.queue.tracks.length ?
						player.queue.tracks
							.map((track, index) => `${index}. ${formatTrack(track)}`)
							.join("\n")
							.slice(0, 4000)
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
					: pluginName === "tts" ? new TTSPlugin()
					: null;
				if (!plugin) throw new Error("Plugin must be youtube, soundcloud, or tts");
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
				const query = args.join(" ").trim();
				const res = await player.playNext(query || null, { requestedBy: message.author.id });
				return message.channel.send(res.track ? "Started the next track." : "No track to play.");
			case "tts": {
				const text = args.join(" ").trim();
				if (!text) return message.channel.send("Usage: `!tts <text>`");
				const result = await player.play(`tts:${text}`, { requestedBy: message.author.id });
				return message.channel.send(result ? "Text-to-speech generated." : "Failed to generate text-to-speech.");
			}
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
				if (volume < 0 || volume > 200) throw new Error("Volume must be between 0 and 200");
				return message.channel.send(player.setVolume(volume) ? `Volume set to **${volume}%**.` : "Could not set volume.");
			}
			case "loop": {
				const mode = args[0]?.toLowerCase();
				if (!["off", "track", "queue", "autoplay"].includes(mode))
					throw new Error("Loop mode must be off, track, queue, or autoplay");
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
			case "lyrics":
			case "ly": {
				const query = args.join(" ").trim();
				const track = query ? { title: query } : player.queue.currentTrack;
				if (!track) throw new Error("No current track and no query provided");
				const cached = !query ? track.metadata?.lyrics : null;
				const res = cached?.text ? cached : await lyrics.fetch(track);
				if (!res || !res.text) {
					return message.channel.send(`No lyrics found for **${track.title}**.`);
				}
				const header = `**Lyrics: ${res.trackName || track.title}**${res.artistName ? ` - ${res.artistName}` : ""} (${res.source || res.provider})\n`;
				const body = res.text.slice(0, 1900 - header.length);
				return message.channel.send(`${header}\`\`\`\n${body}\n\`\`\``);
			}
			case "lyrics-live": {
				if (!args.length) {
					return message.channel.send(`Live lyrics: **${Boolean(player.userdata.liveLyrics)}**`);
				}
				const enabled = ["on", "true", "enabled", "1"].includes(args[0].toLowerCase());
				player.userdata.liveLyrics = enabled;
				if (!enabled) liveLyricsMessages.delete(player.id);
				return message.channel.send(`Live synced lyrics: **${enabled ? "on" : "off"}**`);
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
			case "attach-extension": {
				const extName = args[0] || "lyricsExt";
				if (extName !== "lyricsExt") throw new Error("Only lyricsExt is configured in this example");
				await player.attachExtension(lyrics);
				return message.channel.send(`Attached extension **${extName}**.`);
			}
			case "detach-extension": {
				if (!args[0]) throw new Error("Missing extension name");
				const detached = await player.detachExtension(args[0]);
				return message.channel.send(detached ? `Detached extension **${args[0]}**.` : `Extension **${args[0]}** not attached.`);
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

manager.on("trackStart", (plr, track) => {
	console.log(
		`[${new Date().toISOString()}] [trackStart] ${track.title} | duration=${track.duration}ms | isLive=${track.isLive}`,
	);
	liveLyricsMessages.delete(plr.id);
	void plr.userdata?.channel?.send?.(`Now playing: ${formatTrack(track)}`).catch(() => {});
});

manager.on("trackEnd", (_plr, track) => {
	console.log(`[${new Date().toISOString()}] [trackEnd] ${track?.title}`);
	terminatedReason = "trackEnd";
});

manager.on("queueEnd", (plr) => {
	console.log(`[${new Date().toISOString()}] [queueEnd]`);
	liveLyricsMessages.delete(plr?.id);
	if (!terminatedReason) terminatedReason = "queueEnd";
	void plr?.userdata?.channel?.send?.("Queue ended.").catch(() => {});
});

manager.on("playerError", (plr, error, track) => {
	console.error(`[${new Date().toISOString()}] [playerError]`, error);
	terminatedReason = `playerError: ${error?.message || error}`;
	void plr?.userdata?.channel
		?.send?.(`[playerError] ${track ? `${track.title}: ` : ""}${error?.message || error}`)
		.catch(() => {});
});

manager.on("playerDestroy", (plr) => {
	console.log(`[${new Date().toISOString()}] [playerDestroy]`);
	liveLyricsMessages.delete(plr?.id);
	if (!terminatedReason) terminatedReason = "playerDestroy";
});

manager.on("lyricsCreate", (plr, track, res) => {
	console.log(
		`[${new Date().toISOString()}] [lyricsCreate] ${track.title} | provider=${res.provider} | synced=${Boolean(res.synced)}`,
	);
	if (plr?.userdata?.channel?.send) {
		void plr.userdata.channel
			.send(
				`Lyrics ready for **${track.title}** (${res.source || res.provider}${res.synced ? ", synced" : ""}) — use \`!lyrics\` or \`!lyrics-live on\`.`,
			)
			.catch(() => {});
	}
});

manager.on("lyricsChange", async (plr, track, res) => {
	if (!res?.current) return;
	console.log(`[${new Date().toISOString()}] [lyricsChange] ${track.title}: ${res.current}`);
	if (!plr?.userdata?.liveLyrics || !plr?.userdata?.channel?.send) return;
	const lines = [
		`🎤 **${track.title}**`,
		res.previous ? `> ${res.previous}` : null,
		`**▶ ${res.current}**`,
		res.next ? `> ${res.next}` : null,
	]
		.filter(Boolean)
		.join("\n");
	const existingMsg = liveLyricsMessages.get(plr.id);
	try {
		if (existingMsg && typeof existingMsg.edit === "function") {
			await existingMsg.edit(lines);
		} else {
			const sent = await plr.userdata.channel.send(lines);
			liveLyricsMessages.set(plr.id, sent);
		}
	} catch {
		liveLyricsMessages.delete(plr.id);
	}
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
	"filtersApplied",
	"seek",
	"forwardModeStart",
	"forwardModeEnd",
	"trackStuck",
	"playerIdChange",
];

function formatEventArg(value) {
	if (value instanceof Error) return value.message;
	if (value && typeof value === "object") {
		if (typeof value.title === "string") return value.title;
		try {
			return JSON.stringify(value);
		} catch {
			return "[unserializable]";
		}
	}
	return String(value);
}

for (const eventName of managerEvents) {
	manager.on(eventName, (...args) => {
		const first = args[0];
		const player = first && typeof first === "object" && "userdata" in first ? first : null;
		const payload = args.slice(1).map(formatEventArg).join(" | ");

		console.log(`[${new Date().toISOString()}] [${eventName}] ${payload}`);

		if (player?.userdata?.channel?.send) {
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
});

client.login(process.env.DISCORD_TOKEN);
