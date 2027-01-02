# ZiPlayer: AI Usage Guide

This guide is for AI assistants writing code that **uses** the `ziplayer` npm package (Discord music bots and audio apps). It is
not a guide to changing ZiPlayer itself.

## Start With the Public API

Use the exported `PlayerManager` and `Player` API, imported from `"ziplayer"`. Do not edit files under `node_modules/ziplayer`, do
not import from internal paths, and do not build normal workflows on the Bus or controllers.

The bundled type declarations (`dist/*.d.ts`) are the source of truth for option names and signatures. `README.md` in this package
has longer examples.

## Singleton Access (Recommended)

ZiPlayer exposes a process-wide manager singleton. Create `PlayerManager` once during application startup so it registers the
singleton, then use `getManager()` and `getPlayer(guildId)` from command handlers and other modules. Do not create a manager per
guild/command or attach it to the Discord client just to share it.

```ts
import { PlayerManager, getManager, getPlayer } from "ziplayer";

// Application bootstrap: configure plugins and options once.
new PlayerManager({ plugins, autoCleanup: true });

// In a command or another module:
const manager = getManager(); // PlayerManager | null
if (!manager) throw new Error("ZiPlayer has not been initialized");

let player = getPlayer(guildId); // Player | undefined; lookup only, does not create
if (!player) {
	player = await manager.create(guildId, playerOptions);
}
```

`getManager()` returns `null` until a manager has been constructed. `getPlayer(guildId)` returns `undefined` until that guild's
player has been created; use `manager.create()` to create it. Keep the single manager initialization in the bot's startup path,
and use the helpers wherever code needs to retrieve the shared instances.

## Quick Start

ZiPlayer runs on Node.js 20.3 or newer and uses Discord voice. Playback from text queries requires one or more compatible source
plugins. Install the plugin package separately and pass plugin instances to the manager.

```ts
import { PlayerManager } from "ziplayer";
import { YouTubePlugin, SoundCloudPlugin, SpotifyPlugin, TTSPlugin, AttachmentsPlugin } from "@ziplayer/plugin";
import type { VoiceChannel } from "discord.js";

const manager = new PlayerManager({
	plugins: [
		new TTSPlugin({ defaultLang: "en" }),
		new YouTubePlugin(),
		new SoundCloudPlugin(),
		new SpotifyPlugin(),
		new AttachmentsPlugin({ maxFileSize: 25 * 1024 * 1024 }), //25mb
	],
	autoCleanup: true,
});

async function playInGuild(guildId: string, voiceChannel: VoiceChannel, query: string, userId: string) {
	const player = await manager.create(guildId, {
		leaveOnEnd: true,
		leaveOnEmpty: true,
		volume: 80,
		userdata: {/*User store data*/},
	});

	if (!player.connection) await player.connect(voiceChannel);

	await player.play(query, { requestedBy: userId });
	return player;
}

manager.on("trackStart", (player, track) => {
	console.log(`[${player.id}] Now playing: ${track.title}`);
});

manager.on("playerError", (player, error, track) => {
	console.error(`[${player.id}] ${track?.title ?? "unknown"}: ${error.message}`);
});
```

`VoiceChannel` above represents the guild voice channel object provided by Discord.js; it is not a ZiPlayer class to instantiate.
`manager.create()` is asynchronous and returns the existing player if one is already registered for that guild. `connect()` and
`play()` are asynchronous. Handle rejections at the bot's command boundary.

## Everyday Player API

### Playback

```ts
await player.play("song title", { requestedBy: userId });
await player.play("https://example.com/audio");
await player.play(track); // A Track already resolved by your application
await player.play(searchResult); // Plays the first match, or all tracks when it represents a playlist
await player.play(); // No query: resume, or continue with the queue

await player.pause();
await player.resume();
await player.skip();
await player.skip(2); // Play the queued item at index 2
await player.previous();
await player.seek(45_000); // Position is milliseconds
await player.stop();
player.setVolume(80); // Valid range: 0 to 200
```

`pause`, `resume`, `stop`, and `seek` resolve to a boolean; `skip` and `previous` resolve to the started track or `null`. `play()`
and `playNext()` resolve to `{ track, tracks, query, player }`.

### When a Track Cannot Start

ZiPlayer first retries the track (`antiStuck.maxRetries`, default 2, waiting `retryDelayMs`, default 1000 ms).

- `play(query)`, `playNext(query)`, `skip`, `previous`, and natural track changes then move to the next queued track. Each
  abandoned track emits `playerError`; **the call does not reject for it**, so listen for `playerError` instead of relying on
  `try/catch`. After `antiStuck.controlledSkipThreshold` (default 3) failures in a row, playback stops.
- `play()` and `playNext()` **without a query** reject, so the caller can tell the user.

A track that stalls while buffering is recovered the same number of times and then skipped, with `playerError`.

`play()` still rejects for other problems, such as a destroyed player or calling it on a follower.

### Queue

`player.queue` provides synchronous inspection and queue operations. `queue.add()` accepts a resolved `Track`, not a search
string. Use `player.insert()` when a query needs to be searched before insertion.

```ts
console.log(player.queue.size, player.queue.isEmpty);
console.log(player.queue.currentTrack, player.queue.tracks[0]);

player.queue.add(track);
await player.insert(tracks, player.queue.size); // Append several
await player.insert("another song", 0, userId); // Search and insert at the front

player.queue.remove(0);
player.queue.shuffle();
player.queue.clear();
await player.loop("queue"); // 0 "off", 1 "track", 2 "queue", 3 "autoplay" (modes exclude each other)
player.queue.autoPlay = true;
```

`player.insert(query, index, requestedBy)` is asynchronous and returns the new queue size. Queue methods operate on the player's
shared queue state; do not replace or shadow that state in application code.

### State and Events

Common state is available directly from the facade:

```ts
player.currentTrack;
player.connection;
player.isPlaying;
player.isPaused;
player.isIdle;
player.volume;
player.queue;
```

These are synchronous reads. Register manager-wide events with the typed `manager.on()` API:

| Event                         | Listener arguments               |
| ----------------------------- | -------------------------------- |
| `trackStart`                  | `(player, track)`                |
| `trackEnd`                    | `(player, track)`                |
| `queueEnd`                    | `(player)`                       |
| `trackStuck`                  | `(player, track)`                |
| `volumeChange`                | `(player, oldVolume, newVolume)` |
| `playerError`                 | `(player, error, track?)`        |
| `connectionError`             | `(player, error)`                |
| `queueAdd`                    | `(player, track)`                |
| `queueAddList`                | `(player, tracks)`               |
| `playerPause`, `playerResume` | `(player, track)`                |
| `playerDestroy`               | `(player)`                       |

The first event argument is the affected `Player`, which is useful when one manager serves multiple guilds. See the
`ManagerEvents` type for the complete event list and exact argument types.

### Lifecycle and Configuration

- Create one `PlayerManager` for the process and use `manager.create(guildId, playerOptions)` to get a guild player.
- Connect with `await player.connect(voiceChannel)` before playback unless you pass a `voiceChannel` in `play()` options.
- Call `player.destroy()` when the bot explicitly removes a player. Manager cleanup may also destroy idle players according to its
  options.
- Keep your own per-guild data in `playerOptions.userdata` or in your application, not on internal objects.
- Configure source plugins on `PlayerManagerOptions.plugins`; per-player options such as volume, voice behavior, filters, preload,
  and crossfade belong in `PlayerOptions`.
- A managed player's public ID can be changed at runtime with `player.changePlayerId(newId)` or
  `manager.changePlayerId(currentId, newId)`. This preserves the current controller state and playback; it changes manager lookup
  identity only and does not migrate the Discord voice connection to another guild.
- Check the `PlayerManagerOptions` and `PlayerOptions` types instead of guessing option names or defaults.

### Options

```ts
PlayerOptions {
	leaveOnEnd?: boolean;
	leaveOnEmpty?: boolean;
	pauseOnEmpty?: boolean;
	leaveTimeout?: number;
	volume?: number;
	quality?: "high" | "low" | (string & {});
	selfDeaf?: boolean;
	selfMute?: boolean;
	group?: string;
	extractorTimeout?: number;
	userdata?: Record<string, any>;
	ffmpegPath?: string | null;
	tts?: {
		createPlayer?: boolean;
		interrupt?: boolean;
		volume?: number;
		maxTimeTts?: number;
		mode?: "pause" | "priority";
		backgroundVolume?: number;
		fadeMs?: number;
	};
	extensions?: any[] | string[];
	filters?: (string | AudioFilter)[];
	lowPerformance?: boolean;
	preload?: { enabled?: boolean };
	fade?: { volumeMs?: number; skipMs?: number };
	crossfade?: { enabled?: boolean; autoEnable?: boolean; durationMs?: number };
	antiStuck?: {
		enabled?: boolean;
		maxRetries?: number;
		retryDelayMs?: number;
		stuckTimeoutMs?: number;
		controlledSkipThreshold?: number;
	};
	trackMiddleware?: TrackMiddleware | TrackMiddleware[];
	maxStreamStore?: number;
}
PlayerManagerOptions {
	plugins?: SourcePluginLike[];
	extensions?: any[];
	extractorTimeout?: number;
	autoCleanup?: boolean;
	cleanupInterval?: number;
	enableSearchCache?: boolean;
	enableStatsCollection?: boolean;
	trackMiddleware?: TrackMiddleware | TrackMiddleware[];
	debugLevel?: boolean | PlayerDebugLevel | "info";
	flows?: Record<string, FlowPatchFn>;
}
```

### Unified Browser and Discord Audio Output (Shared AudioResource and Volume)

ZiPlayer can send one player's audio to Discord Voice and to WebAudio subscribers at the same time:

```ts
import { PlayerManager, WebAudioConnection } from "ziplayer";

const manager = new PlayerManager({ autoCleanup: true });
const player = await manager.create(guildId);

// 1. Discord Voice output
const voiceConnection = await player.connect(voiceChannel);
// voiceConnection.subscribe(player) is handled automatically

// 2. WebAudio / WebSocket Gateway output
const webConnection = new WebAudioConnection({ sessionId: player.id });
const publisherSocket = await connectPublisherToYourGateway(player.id);
webConnection.attachSocket(publisherSocket);
const webOutput = await player.connect(webConnection);

// 3. Let ZiPlayer resolve the source Readable and create the inline-volume AudioResource
await player.play(query, { requestedBy: userId });

// Player volume is applied server-side to the shared resource before subscriber fan-out
player.setVolume(65);
```

`setVolume()` applies to both outputs, and attaching or removing a web connection does not interrupt Discord playback. An
`AudioResource` you create outside ZiPlayer may have no inline volume, in which case `setVolume()` cannot change it.

## Common Mistakes to Avoid

- Do not treat `play()`, `connect()`, `insert()`, or playback controls as synchronous; await them and handle `false` or rejection.
- Do not pass a raw search string to `player.queue.add()`. Use `player.play()` or `player.insert()` for queries.
- Do not assume a string query works without a compatible search/stream plugin.
- Do not store your own playback state when the corresponding `Player` getter or queue API already exposes it.
- A player in `PlaybackMode.FORWARD` follows another player. `pause`, `resume`, `stop`, `skip`, `previous`, `seek`, `setVolume`,
  `insert`, and `clearQueue` do nothing on it (returning `false`, `null`, or the unchanged queue size), and `play(query)` rejects.
  Call `await player.unsubscribeForward()` first.
- Avoid low-level exports (`Bus`, controller classes) in ordinary bot code; they are advanced extension points.

## Advanced Extension Points

Only use these when the public API cannot do what is needed.

- `manager.flows.patch(name, (f) => ...)` customizes a built-in flow (`insertBefore`, `insertAfter`, `replace`, `remove`,
  `configure`) and returns a function that reverts the patch. See the patching examples in `README.md`.
- `@ziplayer/net` (a separate package) connects several ZiPlayer processes; see its own documentation.
