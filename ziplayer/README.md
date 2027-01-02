<p align="center">
  <img width="800" alt="ZiPlayer Logo" src="https://raw.githubusercontent.com/ZiProject/ZiPlayer/refs/heads/main/publish/logo.png" />
</p>

> Next-generation, bus-driven, flow-orchestrated audio engine for Discord bots and WebAudio, built on top of `@discordjs/voice`.

[![npm version](https://img.shields.io/npm/v/ziplayer.svg?style=flat-square)](https://www.npmjs.com/package/ziplayer)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.3.0-brightgreen.svg?style=flat-square)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue.svg?style=flat-square)](https://www.typescriptlang.org)
[![Discord](https://img.shields.io/discord/1504721559041081387?logo=discord&label=Discord&color=5865F2)](https://discord.gg/TK9WnFFngu)

ZiPlayer is a modular audio engine for Discord bots and web applications. Its architecture separates the public facade
(`PlayerManager`, `Player`) from the internal execution `Bus`, declarative `FlowRegistry`, and runtime `ControllerSet` — giving
you zero-friction setup for basic bots and full pipeline control for advanced workflows.

<p align="center">
  💬 Need help or have questions?
  <a href="https://discord.gg/TK9WnFFngu"><strong>Join our Discord Community</strong></a>
  for support, discussions, and updates.
</p>

---

## 📚 Table of Contents

- [✨ Key Features](#-key-features)
- [📦 Installation](#-installation)
- [🚀 Basic Usage](#-basic-usage)
  - [One-Line Play with `manager.play()`](#one-line-play-with-managerplay)
  - [Manual Player Setup & Controls](#manual-player-setup--controls)
  - [Singleton Access (`getManager` / `getPlayer`)](#singleton-access-getmanager--getplayer)
  - [Progress & Events](#progress--events)
- [🎵 Intermediate Usage](#-intermediate-usage)
  - [Queue, Loop & AutoPlay](#queue-loop--autoplay)
  - [Saving Audio & Video](#saving-audio--video)
  - [Session Persistence](#session-persistence)
  - [Browser WebAudio Streaming](#browser-webaudio-streaming)
  - [Multi-Guild Forward Mode](#multi-guild-forward-mode)
- [🧩 Advanced Usage: Bus, Patching & Custom Flows](#-advanced-usage-bus-patching--custom-flows)
  - [Bus Handlers & Event Listeners](#bus-handlers--event-listeners)
  - [Default Flows Overview](#default-flows-overview)
  - [Patching Built-in Flows (`options.flows` & `manager.flows.patch`)](#patching-built-in-flows-optionsflows--managerflowspatch)
  - [Building & Running Custom Flows (`flow(...)`)](#building--running-custom-flows-flow)
  - [Distributed Audio & Voice Relay (`@ziplayer/net`)](#distributed-audio--voice-relay-ziplayernet)
- [📡 Events Reference](#-events-reference)
- [⚙️ Configuration Reference](#-configuration-reference)
- [💬 Community & Support](#-community--support)
- [📄 License](#-license)

---

## ✨ Key Features

- 🚌 **Bus & Flow Architecture** — Decoupled execution `Bus` (`before` / `main` / `after` stages) and composable `FlowRegistry`
  pipelines that can be patched or extended without modifying core code.
- 🔌 **Extensible Plugin Ecosystem** — Official plugins for YouTube, SoundCloud, Spotify, Bilibili, TTS, and file attachments,
  plus a clean interface for custom extractors.
- 🎛️ **Real-Time FFmpeg Audio Filters** — Single-pass FFmpeg filter chains (`bassboost`, `nightcore`, `8D`, `vaporwave`,
  `equalizer`, custom filters) with inline volume via `azmq`.
- 🔁 **Smart Autoplay & Queue Management** — Related-track discovery, loop modes (`off`, `track`, `queue`), queue insertion,
  shuffling, and playback history.
- 🔄 **Anti-Stuck & Resilience** — Automatic stall recovery, rapid stream retry, preload fallback, and controlled error-skip
  protection.
- 🎚️ **PCM Audio Mixer & Crossfade** — Multi-slot PCM mixer (`PcmCrossfadeMixer`) supporting smooth crossfade transitions and
  priority TTS mixing over active playback.
- 📻 **Playback Mirror / Forward Mode** — Multi-guild broadcasting where follower players subscribe directly to a leader's audio
  output without re-encoding.
- 💾 **Session Serialization & State Recovery** — Export and restore player state (queue, current track, position, volume, loop
  mode, autoplay, userdata).
- 🌐 **Web / Browser Playback** — Stream Wire Format v1 Opus packets directly to web listeners via `WebAudioConnection` and
  `@ziplayer/client`.
- 🕸️ **Multi-Node Clustering (`@ziplayer/net`)** — Link multiple ZiPlayer nodes over MQTT for distributed stream resolution and
  Discord voice handoff.

---

## 📦 Installation

```bash
npm install ziplayer @discordjs/voice discord.js
```

Recommended audio & plugin packages:

```bash
npm install opusscript ffmpeg-static @ziplayer/plugin
```

> **Note**: An Opus library (such as `opusscript` or `@discordjs/opus`) is required by `@discordjs/voice`. **FFmpeg** is only
> required at runtime when applying audio filters or seeking on non-seekable streams.

---

## 🚀 Basic Usage

### One-Line Play with `manager.play()`

The fastest way to start playing is `manager.play(voiceChannel, query, options)`. It validates the voice channel, creates or
reuses a `Player` (using `options.id ?? voiceChannel.guild?.id ?? voiceChannel.id` as the player ID), joins the channel if needed,
and starts playback:

```ts
import { Client, GatewayIntentBits } from "discord.js";
import { PlayerManager } from "ziplayer";
import { YouTubePlugin, SoundCloudPlugin } from "@ziplayer/plugin";

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
	],
});

const manager = new PlayerManager({
	plugins: [new YouTubePlugin(), new SoundCloudPlugin()],
});

client.on("messageCreate", async (message) => {
	if (message.author.bot || !message.guildId) return;
	if (!message.content.startsWith("!play ")) return;

	const voiceChannel = message.member?.voice?.channel;
	if (!voiceChannel) return message.reply("Please join a voice channel first!");

	const query = message.content.slice(6).trim();

	const result = await manager.play(voiceChannel, query, {
		requestedBy: message.author,
		// id: message.guildId, // Optional: override playerId (defaults to voiceChannel.guild?.id ?? voiceChannel.id)
		// playerOptions: { volume: 80, leaveOnEnd: true },
	});

	if (result.track) {
		await message.reply(`Queued: **${result.track.title}**`);
	}
});

client.login(process.env.DISCORD_TOKEN);
```

### Manual Player Setup & Controls

Create and manage a `Player` directly when you want explicit control over lifecycle and options:

```ts
const player = await manager.create(message.guildId, {
	leaveOnEnd: true,
	leaveOnEmpty: true,
	leaveTimeout: 100_000,
	volume: 100,
	quality: "high",
	userdata: { textChannelId: message.channelId },
});

await player.connect(voiceChannel);

// Accepts query string, Track, Track[], SearchResult, AudioResource, or null (resume/next)
await player.play("Never Gonna Give You Up", { requestedBy: message.author });
await player.play(null); // Resumes if paused, or starts next track if idle

// Playback controls
await player.pause();
await player.resume();
await player.seek(45_000); // Seek to 45s (ms)
await player.skip(); // Skip to next track
await player.skip(2); // Skip directly to queue index 2
await player.previous(); // Play previous track from history
player.setVolume(85); // 0 - 200
await player.stop(); // Stop playback and clear queue
await player.destroy(); // Destroy player and release resources
```

### Singleton Access (`getManager` / `getPlayer`)

Initialize `PlayerManager` once at startup, then access it anywhere without passing references around:

```ts
import { getManager, getPlayer } from "ziplayer";

const manager = getManager(); // PlayerManager | null
const player = getPlayer(guildId); // Player | undefined
```

### Progress & Events

```ts
const time = player.getTime();
// {
//   current: 45000,
//   total: 210000,
//   format: "0:45",
//   formattedCurrent: "0:45",
//   formattedTotal: "3:30",
//   formatted: { current: "0:45", total: "3:30" }
// }

const bar = player.getProgressBar({
	size: 20,
	showTime: true,
	showPercentage: true,
});
// Example: "0:45 ▬▬▬▬🔘▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬ 3:30 (21%)"

manager.on("trackStart", (player, track) => {
	console.log(`[${player.id}] Now playing: ${track.title}`);
});

manager.on("trackEnd", (player, track) => {
	console.log(`[${player.id}] Finished: ${track.title}`);
});

manager.on("queueEnd", (player) => {
	console.log(`[${player.id}] Queue ended.`);
});

manager.on("playerError", (player, error, track) => {
	console.error(`[${player.id}] Error on ${track?.title}:`, error);
});
```

---

## 🎵 Intermediate Usage

### Queue, Loop & AutoPlay

```ts
// Queue inspection
console.log(player.queue.currentTrack);
console.log(player.queue.tracks);
console.log(player.queue.size);
console.log(player.queue.previousTracks);

// Insert at specific index (searches if query is a string)
await player.insert("lofi beats", 0, message.author);

// Queue manipulation
await player.shuffle();
const removed = await player.remove(1);
await player.clearQueue();

// Play next at head of queue
await player.playNext("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
	requestedBy: message.author,
});

// Loop modes: "off" | "track" | "queue"
await player.loop("queue");
const mode = await player.loop(); // Read current loop mode

// AutoPlay
player.autoPlay(true);
const isAutoPlay = player.autoPlay();
```

### Saving Audio & Video

```ts
import fs from "node:fs";

const track = player.queue.currentTrack;
if (track) {
	const audioStream = await player.saveAudio(track);
	audioStream.pipe(fs.createWriteStream("track.mp3"));

	const videoStream = await player.saveVideo(track);
	videoStream.pipe(fs.createWriteStream("track.mp4"));
}
```

### Session Persistence

```ts
// Export serializable session state
const session = player.saveSession();

// Restore into a player instance
const restored = await manager.create(guildId);
await restored.restoreState(session);
```

### Browser WebAudio Streaming

Attach a `WebAudioConnection` to stream the same Opus packets to browser listeners using `@ziplayer/client`:

```ts
import { WebAudioConnection } from "ziplayer";

const webConn = new WebAudioConnection();
webConn.attachSocket(ws);

const registration = await player.connect(webConn, {
	id: "web-listener-1",
	name: "Browser Listener",
});

// Later, disconnect just this WebAudio subscriber
await registration.disconnect();
```

### Multi-Guild Forward Mode

Mirror a leader player's audio stream to follower players with zero extra stream resolution or encoding:

```ts
await followerPlayer.subscribeTo(leaderPlayer);
console.log(followerPlayer.getForwardHealthStatus());

await followerPlayer.unsubscribeForward("done");
```

---

## 🧩 Advanced Usage: Bus, Patching & Custom Flows

Internally, ZiPlayer executes operations as composable **Flows** backed by **Bus** handlers. You can hook into any step, patch
built-in flows, or register completely custom flows.

### Bus Handlers & Event Listeners

Every `exec` step on `manager.bus` runs registered handlers ordered by `stage` (`"before"` → `"main"` → `"after"`) and `priority`
(higher runs first):

```ts
// Intercept stream resolution before it runs
const unregister = manager.bus.reg(
	"stream.get",
	(ctx) => {
		console.log(`[${ctx.playerId}] Resolving stream for: ${ctx.input?.track?.title}`);
	},
	{ stage: "before", priority: 10 },
);

// Listen to internal bus events (exact event type or "*" for all events)
manager.bus.on("track.started", (payload, meta) => {
	console.log(`Event ${meta.type} for player ${meta.playerId}`, payload);
});

// Subscribe to execution trace records (or inspect buffered traces via manager.bus.recent())
const untrace = manager.bus.onTrace((record) => {
	console.log(`[${record.kind}] ${record.name} status=${record.status} (${record.durationMs.toFixed(2)}ms)`);
});
```

### Default Flows Overview

Built-in flows registered on `manager.flows`:

- `play.request`: `input.normalize` → (`search.resolve`) → `queue.add` → emit `queued` → (`conn.connect`) → (`play.start`)
- `play.next`: `input.normalize` → (`search.resolve`) → `queue.addNext` → emit `queued` → (`conn.connect`) → (`play.start`)
- `play.related` _(lane `related`, policy `replace`)_: `related.get` → `queue.addRelated` → `next.compute` → `preload.run`
- `play.start` _(lane `play`, policy `replace`)_: `session.begin` → `idle.cancel` → `track.load` → parallel `playback`:
  - `main` _(required)_: `stream.get` → `session.validate` → `seek.syncPending` → `stream.commit` → `stream.filter` →
    `resource.create` → `audio.play` → `fade.in` → `fade.watch` → `recovery.watch`
  - `related`: `play.related`
- `track.end`: `session.validate` → `stream.destroy` → `next.pick` → `track.advance` (`play.startOrSkip`)
- `stream.reposition` _(lane `stream`, policy `replace`)_: `audio.suppressEnd` → `stream.recreate` / fallback (`stream.get` →
  `stream.ensure` → `session.validate` → `stream.destroy` → `stream.commit`) → `session.validate:afterGet` → `stream.filter` →
  `resource.create` → `audio.play` → `fade.in`
- `seek` _(lane `seek`, policy `replace`)_: `playback.position` → `seek.validate` → (`seek.pending` or `stream.reposition`) → emit
  `track.seeked`
- `filter.apply` _(lane `filter`, policy `queue`)_: `filter.get` → `filter.set`/`add`/`remove`/`clear` → `filter.diff` →
  (`playback.position` → `stream.reposition` → emit `filter.applied`)
- `conn.connect`: `conn.create` → `conn.subscribe` → `presence.watch`
- `player.destroy`: `play.stop` → `conn.destroy` → `preload.cancel` → `extension.detach` → emit `destroyed`

### Patching Built-in Flows (`options.flows` & `manager.flows.patch`)

Use `FlowPatcher` (`insertBefore`, `insertAfter`, `replace`, `remove`, `configure`, `configureFlow`) to customize built-in flows
without modifying core files.

#### Option 1: Patch at `PlayerManager` creation

```ts
import { PlayerManager, code, exec } from "ziplayer";

const manager = new PlayerManager({
	plugins: [/* ... */],
	flows: {
		"play.start": (f) => {
			// Run custom logic before track.load
			f.insertBefore(
				"track.load",
				code("custom.beforeLoad", {
					run: (ctx) => {
						console.log("About to load:", ctx.state.track?.title);
					},
				}),
			);

			// Add an optional webhook step after audio.play
			f.insertAfter("audio.play", exec("custom.webhook", { optional: true }));

			// Override timeout for stream.get
			f.configure("stream.get", { timeoutMs: 25_000 });
		},
	},
});
```

#### Option 2: Patch dynamically at runtime & revert

```ts
manager.bus.reg("custom.audit", async (ctx) => {
	console.log("Queued track URL:", ctx.input?.track?.url);
});

const unpatch = manager.flows.patch("play.request", (f) => {
	f.insertAfter("queue.add", exec("custom.audit", { optional: true }));
});

// Inspect the patched flow structure
console.log(manager.flows.describe("play.request"));

// Revert this patch or reset all patches on a flow
unpatch();
// manager.flows.reset("play.request");
```

### Building & Running Custom Flows (`flow(...)`)

Define new flows with the `flow(name)` DSL (`.lane()`, `.exec()`, `.code()`, `.emit()`, `.if()`, `.par()`, `.timeoutMs()`) and
register them on `manager.flows`:

```ts
import { flow } from "ziplayer";

const playWithAnnouncementFlow = flow("custom.playWithAnnouncement")
	.lane({ key: "announce", policy: "queue" })
	.timeoutMs(15_000)
	.exec("custom.announce", { optional: true, timeoutMs: 5_000 })
	.exec("play.request", { require: true })
	.emit("custom.announced", (state) => ({ query: state.query }))
	.build();

manager.bus.reg("custom.announce", async (ctx) => {
	console.log(`Preparing playback for: ${ctx.input?.query}`);
});

manager.flows.define(playWithAnnouncementFlow);

await manager.flows.run(
	"custom.playWithAnnouncement",
	{
		playerId: player.id,
		player: player.handle(),
		query: "https://example.com/song",
	},
	{ playerId: player.id },
);
```

### Distributed Audio & Voice Relay (`@ziplayer/net`)

Use `@ziplayer/net` to connect multiple ZiPlayer processes over MQTT for distributed stream resolution and Discord voice session
handoff (`voiceAdapterCreator` relay with end-to-end encrypted control/voice credentials). See the `net/` package in the monorepo
for cluster setup.

---

## 📡 Events Reference

Listen to events on `PlayerManager` (`manager.on(event, ...)`):

| Event                           | Arguments                            | Description                                        |
| ------------------------------- | ------------------------------------ | -------------------------------------------------- |
| `trackStart`                    | `(player, track)`                    | Fired when a track begins playing                  |
| `trackEnd`                      | `(player, track)`                    | Fired when a track finishes playing                |
| `willPlay`                      | `(player, track, relatedTracks)`     | Fired when the next autoplay track is predicted    |
| `queueEnd`                      | `(player)`                           | Fired when the queue and autoplay are exhausted    |
| `queueAdd`                      | `(player, track)`                    | Fired when a single track is added to the queue    |
| `queueAddList`                  | `(player, tracks)`                   | Fired when multiple tracks / playlists are queued  |
| `queueRemove`                   | `(player, track, index)`             | Fired when a track is removed from the queue       |
| `playerPause`                   | `(player, track)`                    | Fired when playback is paused                      |
| `playerResume`                  | `(player, track)`                    | Fired when playback is resumed                     |
| `playerStop`                    | `(player)`                           | Fired when playback stops                          |
| `playerDestroy`                 | `(player)`                           | Fired when a player is destroyed                   |
| `playerIdChange`                | `(player, newPlayerId, oldPlayerId)` | Fired when `player.changePlayerId()` updates an ID |
| `volumeChange`                  | `(player, oldVolume, newVolume)`     | Fired when volume changes                          |
| `seek`                          | `(player, { track, position })`      | Fired when a track is seeked                       |
| `trackStuck`                    | `(player, track)`                    | Fired when anti-stuck recovery detects a stall     |
| `playerError`                   | `(player, error, track?)`            | Fired when a player-level error occurs             |
| `connectionError`               | `(player, error)`                    | Fired when a Discord voice connection errors       |
| `streamError`                   | `(player, error, track)`             | Fired when stream resolution/reading errors        |
| `filterApplied`                 | `(player, filter)`                   | Fired when an audio filter is added                |
| `filterRemoved`                 | `(player, filter)`                   | Fired when an audio filter is removed              |
| `filtersCleared`                | `(player)`                           | Fired when all audio filters are cleared           |
| `filtersApplied`                | `(player, { filters, position })`    | Fired when active filters are applied to playback  |
| `ttsStart` / `ttsEnd`           | `(player, payload?)` / `(player)`    | Fired when TTS playback starts or ends             |
| `forwardModeStart`              | `(player, leader)`                   | Fired when forward mode starts                     |
| `forwardModeEnd`                | `(player, leader, reason?)`          | Fired when forward mode ends                       |
| `lyricsCreate` / `lyricsChange` | `(player, track, lyrics)`            | Fired by lyrics extensions                         |
| `voiceCreate`                   | `(player, evt)`                      | Fired by voice extensions                          |
| `stats`                         | `(stats)`                            | Periodic manager stats snapshot                    |
| `debug`                         | `(message, ...args)`                 | Debug log output                                   |

---

## ⚙️ Configuration Reference

### `PlayerManagerOptions`

| Option                  | Type                                                                                | Default | Description                                        |
| ----------------------- | ----------------------------------------------------------------------------------- | ------- | -------------------------------------------------- |
| `plugins`               | `SourcePluginLike[]`                                                                | `[]`    | Source/search plugins registered globally          |
| `extensions`            | `any[]`                                                                             | `[]`    | Extensions activated on manager startup            |
| `extractorTimeout`      | `number`                                                                            | `50000` | Timeout (ms) for plugin search/stream extraction   |
| `autoCleanup`           | `boolean`                                                                           | `false` | Periodically clean up inactive players             |
| `cleanupInterval`       | `number`                                                                            | —       | Interval (ms) for `autoCleanup`                    |
| `enableSearchCache`     | `boolean`                                                                           | `false` | Enable in-memory search result caching             |
| `enableStatsCollection` | `boolean`                                                                           | `false` | Emit periodic `stats` events                       |
| `trackMiddleware`       | `TrackMiddleware \| TrackMiddleware[]`                                              | —       | Global middleware applied to resolved tracks       |
| `debugLevel`            | `boolean \| "off" \| "error" \| "warn" \| "info" \| "debug" \| "verbose" \| "time"` | —       | `true` enables `"debug"`; `false` disables logging |
| `flows`                 | `Record<string, (f: FlowPatcher) => void>`                                          | —       | Patch built-in flows during manager construction   |

### `PlayerOptions`

| Option                  | Type                                                                      | Default                              | Description                                            |
| ----------------------- | ------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------ |
| `leaveOnEnd`            | `boolean`                                                                 | `true`                               | Leave voice channel when queue ends                    |
| `leaveOnEmpty`          | `boolean`                                                                 | `true`                               | Leave voice channel when everyone else leaves          |
| `pauseOnEmpty`          | `boolean`                                                                 | `false`                              | Pause playback when voice channel becomes empty        |
| `leaveTimeout`          | `number`                                                                  | `100000`                             | Delay (ms) before leaving on end/empty                 |
| `volume`                | `number`                                                                  | `100`                                | Initial volume (`0` - `200`)                           |
| `quality`               | `"high" \| "low"`                                                         | `"high"`                             | Preferred stream quality                               |
| `selfDeaf` / `selfMute` | `boolean`                                                                 | `true` / `false`                     | Discord voice join deaf/mute flags                     |
| `group`                 | `string`                                                                  | `"default"`                          | Voice connection group name                            |
| `extractorTimeout`      | `number`                                                                  | `50000`                              | Per-player extractor timeout (ms)                      |
| `ffmpegPath`            | `string \| null`                                                          | —                                    | Explicit FFmpeg binary path                            |
| `filters`               | `(string \| AudioFilter)[]`                                               | `[]`                                 | Initial FFmpeg audio filters                           |
| `lowPerformance`        | `boolean`                                                                 | `false`                              | Disable heavy features (preload/crossfade) on low-spec |
| `preload`               | `{ enabled? }`                                                            | `{ enabled: true }`                  | Preload next track configuration                       |
| `crossfade`             | `{ enabled?, autoEnable?, durationMs? }`                                  | `{ enabled: true, durationMs: 500 }` | Crossfade transition configuration                     |
| `antiStuck`             | `{ enabled?, maxRetries?, controlledSkipThreshold?, ... }`                | —                                    | Stall detection and retry configuration                |
| `tts`                   | `{ mode?, interrupt?, volume?, backgroundVolume?, maxTimeTts?, fadeMs? }` | —                                    | TTS playback and priority mixer settings               |
| `extensions`            | `any[] \| string[]`                                                       | `[]`                                 | Extensions attached to this player                     |
| `userdata`              | `Record<string, any>`                                                     | `{}`                                 | Custom per-player metadata                             |

---

## 💬 Community & Support

Join our Discord server for help, feature discussions, and updates: [https://discord.gg/TK9WnFFngu](https://discord.gg/TK9WnFFngu)

---

## 📄 License

MIT License
