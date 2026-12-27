/**
 * 16-slash-commands: Discord Slash Commands + Autocomplete + AttachmentsPlugin.
 * See README.md for setup and usage.
 */
require("dotenv").config();
const { Client, Events, GatewayIntentBits, REST, Routes, SlashCommandBuilder } = require("discord.js");
const { PlayerManager } = require("ziplayer");
const { AttachmentsPlugin, SoundCloudPlugin, SpotifyPlugin, YouTubePlugin } = require("@ziplayer/plugin");

const token = process.env.DISCORD_TOKEN;
if (!token) {
	console.error("Missing DISCORD_TOKEN in .env");
	process.exit(1);
}

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const manager = new PlayerManager({
	plugins: [
		new AttachmentsPlugin({ maxFileSize: 25 * 1024 * 1024 }),
		new SoundCloudPlugin(),
		new YouTubePlugin(),
		new SpotifyPlugin(),
	],
});

manager.on("trackStart", (player, track) => {
	player.userdata?.channel?.send(`▶ Started playing: **${track.title}**`).catch(() => {});
});

manager.on("trackAdd", (player, track) => {
	player.userdata?.channel?.send(`✅ Added to queue: **${track.title}**`).catch(() => {});
});

manager.on("playerError", (player, error) => {
	console.error("[playerError]", error);
	player.userdata?.channel?.send(`❌ Player error: ${error?.message || error}`).catch(() => {});
});

const commands = [
	new SlashCommandBuilder()
		.setName("play")
		.setDescription("Play a song by search query, URL, or uploaded audio file")
		.addStringOption((opt) => opt.setName("query").setDescription("Song name or URL").setAutocomplete(true))
		.addAttachmentOption((opt) => opt.setName("attachment").setDescription("Audio file attachment to play")),
	new SlashCommandBuilder().setName("skip").setDescription("Skip the current track"),
	new SlashCommandBuilder().setName("pause").setDescription("Pause playback"),
	new SlashCommandBuilder().setName("resume").setDescription("Resume playback"),
	new SlashCommandBuilder().setName("queue").setDescription("Show the current queue"),
	new SlashCommandBuilder().setName("nowplaying").setDescription("Show the currently playing track"),
	new SlashCommandBuilder()
		.setName("volume")
		.setDescription("Get or set the playback volume (0-100)")
		.addIntegerOption((opt) => opt.setName("level").setDescription("Volume level (0-100)").setMinValue(0).setMaxValue(100)),
	new SlashCommandBuilder().setName("stop").setDescription("Stop playback and clear the queue"),
	new SlashCommandBuilder().setName("leave").setDescription("Disconnect the bot from the voice channel"),
].map((cmd) => cmd.toJSON());

client.once(Events.ClientReady, async (readyClient) => {
	console.log(`Logged in as ${readyClient.user.tag}`);
	const rest = new REST({ version: "10" }).setToken(token);
	const guildId = process.env.GUILD_ID;

	try {
		if (guildId) {
			await rest.put(Routes.applicationGuildCommands(readyClient.user.id, guildId), { body: commands });
			console.log(`Registered ${commands.length} guild slash commands for ${guildId}`);
		} else {
			await rest.put(Routes.applicationCommands(readyClient.user.id), { body: commands });
			console.log(`Registered ${commands.length} global slash commands`);
		}
	} catch (err) {
		console.error("Failed to register slash commands:", err);
	}
});

client.on(Events.InteractionCreate, async (interaction) => {
	if (interaction.isAutocomplete()) {
		if (interaction.commandName !== "play") return;
		const focused = interaction.options.getFocused().trim();
		if (focused.length < 2 || focused.startsWith("http")) {
			await interaction.respond([]).catch(() => {});
			return;
		}
		try {
			const result = await manager.search(focused, interaction.user.id);
			const choices = (result?.tracks || []).slice(0, 10).map((t) => ({
				name: `${t.title}`.slice(0, 100),
				value: (t.url || t.title).slice(0, 100),
			}));
			await interaction.respond(choices);
		} catch {
			await interaction.respond([]).catch(() => {});
		}
		return;
	}

	if (!interaction.isChatInputCommand() || !interaction.guild) return;
	const { commandName } = interaction;

	if (commandName === "play") {
		const voiceChannel = interaction.member?.voice?.channel;
		if (!voiceChannel) {
			return interaction.reply({ content: "❌ You must be in a voice channel.", ephemeral: true });
		}

		const attachment = interaction.options.getAttachment("attachment");
		const query = attachment?.url || interaction.options.getString("query");
		if (!query) {
			return interaction.reply({ content: "❌ Provide a `query` or an `attachment`.", ephemeral: true });
		}

		await interaction.deferReply();
		try {
			const ok = await manager.play(voiceChannel, query, {
				userdata: { channel: interaction.channel },
				selfDeaf: true,
			});
			return interaction.editReply(ok ? `✅ Enqueued: **${attachment ? attachment.name : query}**` : "❌ No results found.");
		} catch (err) {
			console.error(err);
			return interaction.editReply("❌ Could not play that track or join your voice channel.");
		}
	}

	const player = manager.get(interaction.guild.id);
	if (!player || (!player.isPlaying && commandName !== "leave")) {
		return interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
	}

	if (commandName === "skip") {
		await player.skip();
		return interaction.reply("⏭ Skipped the current track.");
	}
	if (commandName === "pause") {
		if (player.isPaused) return interaction.reply({ content: "❌ Already paused.", ephemeral: true });
		await player.pause();
		return interaction.reply("⏸ Paused playback.");
	}
	if (commandName === "resume") {
		if (!player.isPaused) return interaction.reply({ content: "❌ Not paused.", ephemeral: true });
		await player.resume();
		return interaction.reply("▶ Resumed playback.");
	}
	if (commandName === "queue") {
		const current = player.currentTrack;
		const upcoming = player.upcomingTracks
			.slice(0, 10)
			.map((t, i) => `${i + 1}. ${t.title}`)
			.join("\n");
		return interaction.reply(`**Now Playing:** ${current?.title || "None"}\n\n**Upcoming:**\n${upcoming || "Queue is empty"}`);
	}
	if (commandName === "nowplaying") {
		const current = player.currentTrack;
		const progress = player.getProgressBar();
		return interaction.reply(`▶ **${current?.title || "Unknown"}**\n${progress}`);
	}
	if (commandName === "volume") {
		const level = interaction.options.getInteger("level");
		if (level === null) return interaction.reply(`🔊 Current volume: **${player.volume}%**`);
		player.setVolume(level);
		return interaction.reply(`🔊 Volume set to **${level}%**`);
	}
	if (commandName === "stop") {
		await player.stop();
		return interaction.reply("⏹ Stopped playback and cleared the queue.");
	}
	if (commandName === "leave") {
		await player.destroy();
		return interaction.reply("👋 Left the voice channel.");
	}
});

client.login(token);
