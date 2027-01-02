<img width="1175" height="305" alt="logo" src="https://raw.githubusercontent.com/ZiProject/ZiPlayer/refs/heads/main/publish/logo.png" />

# @ziplayer/extension

A collection of extensions for ZiPlayer. Currently ships with `voiceExt` — listens to voice in a Discord voice channel, performs
Speech‑to‑Text, and emits results directly on the `PlayerManager` for your app to consume. More extensions can be built in the
future (TTS, audio effects/filters, AutoDJ, lyrics, moderation, …).

• This package assumes you’re using ZiPlayer core (`ziplayer`) and a Discord bot with voice permissions.

## Installation

```bash
npm install @ziplayer/extension
# Recommended peer deps:
npm install ziplayer @ziplayer/plugin @discordjs/voice discord.js
```

## Current Features

### Player-scoped extensions and Bus events

An extension is attached to a specific player and receives that `Player` in its `active()` context. `Player.attachExtension()`
also runs activation and resolves after the extension is ready; `Player.detachExtension()` runs the extension cleanup hook. For
core Bus events, extensions can use the protected `subscribeBus()` helper on `BaseExtension`. It scopes the listener to the
attached player's ID and automatically removes the listener when detached, so event handlers can safely inspect or update event
payloads and use the attached player without receiving another player's events.

```ts
import { BaseExtension, PlayerManager } from "ziplayer";

class QueueObserver extends BaseExtension {
	name = "QueueObserver";
	version = "1.0.0";
	player = null;

	active({ player }) {
		this.subscribeBus("queueAdd", ({ track }) => {
			track.metadata = { ...track.metadata, observedByExtension: true };
			console.log(`[${player.id}] queued ${track.title}`);
		});
		return true;
	}
}

const player = await manager.create(guildId, { extensions: [] });
await player.attachExtension(new QueueObserver());
```

### lyricsExt (Lyrics Fetcher & Sync)

`lyricsExt` fetches plain, line-synced, and word/syllable-synced lyrics from multiple providers with automatic fallback, candidate
scoring, and real-time playback synchronization.

**Provider priority (`provider: "auto"`, default):**

1. **LastWave** (`lastwave`) — word-sync & line-sync JSON (`clashgram.org`)
2. **lrc.red** (`lrcred`) — ISRC lookup, enhanced LRC/TTML word-sync (`lrc.red`, requires attribution/link back to
   `https://lrc.red/`)
3. **AMLL** (`amll`) — TTML word/syllable-sync with rich metadata (`api.amll.dev`)
4. **LyricsDB** (`lyricsdb`) — URL/ISRC/query TTML with word timing, translations, and pronunciation (`lyricsdb.kollod.dev`)
5. **LRCLIB** (`lrclib`) — line-synced & plain lyrics (`lrclib.net`)
6. **Lyrics.ovh** (`lyricsovh`) — plain lyrics via `/suggest` artist resolution + `/v1/{artist}/{title}`

**Quality & scoring:**

- Sync quality priority: `syllable` > `word` > `line` > `plain`
- Candidate scoring weights: ISRC / track ID match (35%), Title + Artist match (25%), Sync quality (25%), Duration match (15%)

#### Usage with ZiPlayer (`PlayerManager` & `Player`)

Attach `lyricsExt` to `PlayerManager` (or a specific `Player` via `player.attachExtension(...)`) to automatically fetch lyrics on
`track.started`, attach `track.metadata.lyrics`, and emit `lyricsCreate` / `lyricsChange` events synchronized with seek, pause,
resume, and playback speed filters (e.g. nightcore):

```ts
import { PlayerManager } from "ziplayer";
import { SoundCloudPlugin, YouTubePlugin } from "@ziplayer/plugin";
import { lyricsExt } from "@ziplayer/extension";

const manager = new PlayerManager({
	plugins: [new SoundCloudPlugin(), new YouTubePlugin()],
	extensions: [
		new lyricsExt(null, {
			provider: "auto",
			includeSynced: true,
			autoFetchOnTrackStart: true,
			sanitizeTitle: true,
			maxLength: 32_000,
		}),
	],
});

manager.on("lyricsCreate", (player, track, res) => {
	console.log(`[${player.guildId}] Lyrics loaded for ${track.title} via ${res.source} (${res.url})`);
});

manager.on("lyricsChange", (player, track, res) => {
	if (res.current) {
		console.log(`[${player.guildId}] ${res.current}`);
	}
});
```

#### Standalone Usage (without `Player` / `PlayerManager`)

You can call `ext.fetch()` directly with a minimal track-like object (`title`, optional `url`, `duration`, `metadata.author`,
`metadata.isrc`) without starting a Discord bot or creating a `PlayerManager`:

```ts
import { lyricsExt } from "@ziplayer/extension";

const lyrics = new lyricsExt(null, {
	provider: "auto", // or pin "lastwave" | "lrcred" | "amll" | "lyricsdb" | "lrclib" | "lyricsovh"
	includeSynced: true,
	sanitizeTitle: true,
});

const result = await lyrics.fetch({
	id: "EDt3rQxb_mU",
	title: "Bad Boy",
	url: "https://www.youtube.com/watch?v=EDt3rQxb_mU",
	duration: 238,
	metadata: {
		author: "CASCADA",
	},
} as any);

if (result) {
	console.log(`Provider: ${result.provider} (${result.syncType})`);
	console.log(`Source: ${result.source} - ${result.url}`);
	console.log(result.text);
	// Word-level lines (when available from LastWave, lrc.red, AMLL, or LyricsDB):
	console.log(result.lines?.[0]?.words);
}
```

#### Credit & Attribution

Every `LyricsResult` includes `source` (display name) and `url` (provider homepage). When displaying lyrics in your app or bot,
credit the provider and link back to `result.url` wherever its data is shown (especially required by providers such as
[lrc.red](https://lrc.red/)).

| Provider (`provider`) | Credit (`source`) | Link (`url`)                   |
| --------------------- | ----------------- | ------------------------------ |
| `lastwave`            | `LastWave`        | `https://clashgram.org/`       |
| `lrcred`              | `lrc.red`         | `https://lrc.red/`             |
| `amll`                | `AMLL`            | `https://amll.dev/`            |
| `lyricsdb`            | `LyricsDB`        | `https://lyricsdb.kollod.dev/` |
| `lrclib`              | `LRCLIB`          | `https://lrclib.net/`          |
| `lyricsovh`           | `Lyrics.ovh`      | `https://lyrics.ovh/`          |

#### Options (`LyricsOptions`)

- `provider`: `"auto" | LyricsProvider | LyricsProvider[]` (default: `"auto"`). `"auto"` tries providers in priority order; a
  provider string selects only that provider; an array tries only its listed providers, in order.
- `includeSynced`: `boolean` – Include synced LRC/TTML lyrics when available (default: `true`)
- `autoFetchOnTrackStart`: `boolean` – Auto-fetch on `track.started` when attached to a player (default: `true`)
- `sanitizeTitle`: `boolean` – Strip noisy suffixes like `(Official Video)`, `[Lyrics]`, `4K` (default: `true`)
- `maxLength`: `number` – Maximum character length for `text` and `synced` (default: `32000`)

### voiceExt (Speech‑to‑Text)

- Auto‑hooks into `player.connection.receiver` after you `connect()` to a voice channel.
- Buffers audio frames, decodes Opus → PCM 48kHz, converts stereo → mono, applies a simple RMS‑based level check.
- Waits ~2s after the user stops speaking before sending audio to Google Speech (configurable).
- Calls Google Speech API v2 with options for `lang`, `profanityFilter`, and API `key`.
- Emits `voiceCreate` DIRECTLY via the `PlayerManager` (payload includes transcript, userId, channelId, guildId, …).
- Falls back to emitting on the `player` if a manager is not available.

> Note: Provide your own API key via `GSPEECH_V2_KEY` env or the `key` option and respect the service’s terms. If no key is
> provided, the extension uses a shared fallback key intended for development/testing only; set your own key to control quota and
> ensure compliance.

## Quick Start

TypeScript / ESM

```ts
import { PlayerManager } from "ziplayer";
import { SoundCloudPlugin, YouTubePlugin, SpotifyPlugin } from "@ziplayer/plugin";
import { voiceExt } from "@ziplayer/extension";

const manager = new PlayerManager({
	plugins: [new SoundCloudPlugin(), new YouTubePlugin(), new SpotifyPlugin()],
	extensions: [
		new voiceExt(null, {
			// Options (see below)
			lang: "vi-VN",
			minimalVoiceMessageDuration: 1,
			postSilenceDelayMs: 2000,
		}),
	],
});

// Receive transcripts
manager.on("voiceCreate", (player, evt) => {
	console.log(`User ${evt.userId} said: ${evt.content}`);
});
```

CommonJS

```js
const { PlayerManager } = require("ziplayer");
const { SoundCloudPlugin, YouTubePlugin, SpotifyPlugin } = require("@ziplayer/plugin");
const { voiceExt } = require("@ziplayer/extension");

const manager = new PlayerManager({
	plugins: [new SoundCloudPlugin(), new YouTubePlugin(), new SpotifyPlugin()],
	extensions: [new voiceExt()],
});

manager.on("voiceCreate", (player, evt) => {
	console.log(`User ${evt.userId}: ${evt.content}`);
});
```

When you create a player and `connect()` to a voice channel, the extension automatically attaches to the receiver and starts
listening. After the user stops speaking, the extension waits briefly, then sends audio to Google Speech and emits a `voiceCreate`
event with this payload:

```ts
type VoiceCreatePayload = {
	content: string; // transcript
	userId: string; // speaker ID
	channelId: string; // voice channel ID
	guildId: string; // server ID
	user?: any; // Discord user object if a client is provided
	channel?: any; // Discord channel object if a client is provided
};
```

## Options (SpeechOptions)

- ignoreBots: boolean – Ignore bot users (default: true)
- focusUser?: string – Only listen to a specific user (default: undefined)
- minimalVoiceMessageDuration: number – Minimum duration in seconds to accept (default: 1)
- postSilenceDelayMs?: number – Delay after silence before STT (default: 2000)
- lang: string – Google Speech language code (default: "vi-VN")
- key?: string – Google Speech v2 API key (default: from `process.env.GSPEECH_V2_KEY`)
- profanityFilter?: boolean – Enable profanity filtering (default: false)
- onVoiceChange?: (ctx) => Partial<SpeechOptions> | void | Promise<Partial<SpeechOptions> | void> – Hook called on every
  `speaking.start`; return overrides like `{ lang: "en-US" }` to apply per session.

Initialize with options:

```ts
new voiceExt(null, { client, lang: "vi-VN", postSilenceDelayMs: 2500 });
```

Or update after attaching:

```ts
ext.attach(client, { focusUser: "123456789012345678" });
```

Per‑session overrides via `onVoiceChange` (e.g., switch language by user or guild):

```ts
new voiceExt(null, {
	//options
	onVoiceChange: async ({ userId, guildId, current }) => {
		// Example: force English for a specific guild, else keep current
		if (guildId === "123456789012345678") return { lang: "en-US" };
		// Example: user-specific override
		if (userId === "999999999999999999") return { lang: "ja-JP" };
		return; // no change
	},
	resolveSpeech: async (monoBuffer, SpeechOptions) => {
		//monoBuffer to string
		//return string
		return;
	},
});
```

If you pass a Discord.js `client`, the payload will include resolved `user` and `channel` objects when possible.

### Lavalink Process Extension

Use `lavalinkExt` when you need ZiPlayer to manage an external Lavalink JVM node. The extension starts, stops, and optionally
restarts the Lavalink jar and forwards lifecycle events through the manager/player.

```ts
import { PlayerManager } from "ziplayer";
import { lavalinkExt } from "@ziplayer/extension";

const lavalink = new lavalinkExt(null, {
	nodes: [
		{
			identifier: "locallavalink",
			password: "youshallnotpass",
			host: "localhost",
			port: 2333,
			secure: false,
		},
	],
	client: client,
	searchPrefix: "scsearch",
});

const manager = new PlayerManager({
	extensions: ["lavalinkExt"],
});
```

### 3. Component Architecture

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   ZiPlayer      │    │  LavalinkExt     │    │  Lavalink v4    │
│   Extension     │◄──►│  WebSocket       │◄──►│  Server         │
│                 │    │  Handler         │    │                 │
└─────────────────┘    └──────────────────┘    └─────────────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Player        │    │  Node Manager    │    │  WebSocket      │
│   Manager       │    │  - Connection    │    │  Events         │
│                 │    │  - Reconnection  │    │  - Ready        │
└─────────────────┘    │  - Stats Update  │    │  - Stats        │
                       └──────────────────┘    │  - PlayerUpdate │
                                               │  - Events       │
                                               └─────────────────┘
```

### Discord Rich Presence Extension

Use `richPresenceExt` to broadcast currently playing track information directly to the local Discord desktop client via IPC. It
displays song titles, artist/author, interactive timeline progress bar, thumbnail artwork, and maintains status even when idle.

```ts
import { richPresenceExt } from "@ziplayer/extension";

const rpc = new richPresenceExt({
	clientId: "YOUR_DISCORD_APPLICATION_ID", // optional override
	activityType: "Listening", // "Listening" | "Playing"
	showTimeline: true, // displays start/end time bar
	showThumbnail: true, // displays track thumbnail
	showIdle: true, // displays idle presence when not playing
	idleDetails: "Chờ phát nhạc",
	idleState: "Zimusix",
});

await player.attachExtension(rpc);
```

## Requirements & Tips

- Your bot needs the `GuildVoiceStates` intent.
- Consider `selfDeaf: true` when joining to avoid echo.
- Provide your own Google key (`GSPEECH_V2_KEY`) to control quota.
- Subscribe to the `debug` event on Player/Manager to inspect logs.

## Roadmap (future ideas)

- Text‑to‑Speech (TTS) and voice responses in voice channels.
- Voice Commands ("pause", "skip", "next", …) without prefixes.
- Local STT (e.g., Whisper/Vosk) to avoid external services.
- Audio FX/Filters (bass boost, 8D, nightcore, karaoke, …).
- AutoDJ/Recommendations based on listening history.
- Lyrics fetcher + auto‑caption.
- Moderation (banned word detection, voice logs).
- Analytics/metrics for listening sessions.
- Queue persistence/restore on bot restarts.

Contributions and ideas are welcome!

## License

MIT
