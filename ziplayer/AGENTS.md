# ZiPlayer Core: AI Usage Guide

This guide helps AI assistants use the `ziplayer` package correctly and make focused changes in `ziplayer/`.

## Start With the Public API

For bot or application code, use the exported `PlayerManager` and `Player` API. Do not build normal user workflows directly on the
Bus or controllers. Read the advanced sections only when a task requires changing `ziplayer/src/**` internals.

The main public entry points are exported from [`src/index.ts`](src/index.ts). The API implementation is in
[`src/player/Player.ts`](src/player/Player.ts), manager behavior is in
[`src/player/PlayerManager.ts`](src/player/PlayerManager.ts), and public types are in [`src/types/`](src/types/).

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
import type { VoiceChannel } from "ziplayer";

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
		userdata: {
			/*User store data*/
		},
	});

	if (!player.connection) await player.connect(voiceChannel);

	const result = await player.play(query, { requestedBy: userId });
	if (!result) {
		console.error("The query could not be played");
	}
	return player;
}

manager.on("trackStart", (player, track) => {
	console.log(`[${player.id}] Now playing: ${track.title}`);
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
await player.play(null); // Resume playback from the existing queue when supported

await player.pause();
await player.resume();
await player.skip();
await player.skip(2); // Play the queued item at index 2
await player.previous();
await player.seek(45_000); // Position is milliseconds
await player.stop();
player.setVolume(80); // Valid range: 0 to 200
```

Most playback controls resolve to a boolean indicating whether the operation succeeded. `play()` resolves to a `PlayResult` or
`false`. Check the result instead of assuming a search or playback request succeeded.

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

`player.insert(query, index, requestedBy)` is asynchronous and returns the new queue size. Queue methods operate on the player's shared
queue state; do not replace or shadow that state in application code.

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

| Event                         | Listener arguments        |
| ----------------------------- | ------------------------- |
| `trackStart`                  | `(player, track)`         |
| `trackEnd`                    | `(player, track)`         |
| `queueEnd`                    | `(player)`                |
| `playerError`                 | `(player, error, track?)` |
| `connectionError`             | `(player, error)`         |
| `queueAdd`                    | `(player, track)`         |
| `queueAddList`                | `(player, tracks)`        |
| `playerPause`, `playerResume` | `(player, track)`         |
| `playerDestroy`               | `(player)`                |

The first event argument is the affected `Player`, which is useful when one manager serves multiple guilds. See `ManagerEvents` in
[`src/types/ziplayer.ts`](src/types/ziplayer.ts) for the complete event list and exact argument types.

### Lifecycle and Configuration

- Create one `PlayerManager` for the process and use `manager.create(guildId, playerOptions)` to get a guild player.
- Connect with `await player.connect(voiceChannel)` before playback unless you pass a `voiceChannel` in `play()` options.
- Call `player.destroy()` when the bot explicitly removes a player. Manager cleanup may also destroy idle players according to its
  options.
- Player-scoped runtime state belongs in controller slots keyed by `playerId`.
- Configure source plugins on `PlayerManagerOptions.plugins`; per-player options such as volume, voice behavior, filters, preload,
  and crossfade belong in `PlayerOptions`.
- A managed player's public ID can be changed at runtime with `player.changePlayerId(newId)` or
  `manager.changePlayerId(currentId, newId)`. This preserves the current controller state and playback; it changes manager lookup
  identity only and does not migrate the Discord voice connection to another guild.
- The canonical option definitions are `PlayerManagerOptions` and `PlayerOptions` in
  [`src/types/ziplayer.ts`](src/types/ziplayer.ts). Prefer those definitions over guessing option names or defaults.

### Unified Browser and Discord Audio Output (Shared AudioResource and Volume)

ZiPlayer can send the same `AudioPlayer` output to Discord Voice and WebAudio subscribers. In the normal managed playback path,
`PlaybackController` creates a Discord `AudioResource` with inline volume, and the `AudioPlayer` dispatches its resulting Opus
packets to each ready subscriber:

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

#### Key Architecture Guarantees:

- **One shared player/resource**: The source `Readable` is wrapped in an inline-volume `AudioResource` and started with
  `AudioPlayer.play(resource)`. Pause, resume, stop, skip, and `Player.setVolume()` remain player-level controls.
- **Server-side volume before fan-out**: `AudioPlayer._stepPrepare()` distributes the post-volume Opus packets to all playable
  subscribers. Discord and browser outputs therefore hear the same server-controlled volume.
- **No FFmpeg required for inline Opus volume**: The inline volume path uses the installed Opus codec implementation.
- **Independent non-blocking fan-out**: `WebAudioConnection` implements the complete duck-typed `@discordjs/voice`
  `VoiceConnection` contract (`state.status === "ready"`, `prepareAudioPacket`, `dispatchAudio`, `setSpeaking`,
  `onSubscriptionRemoved`). Frame queuing to WebSocket sockets is fully non-blocking; slow or stalled web clients drop excess
  packets (`drop-newest` policy) without stalling Discord Voice packet dispatch or blocking the 20 ms audio scheduler.
- **Distinct wire outputs**: Discord Voice encrypts/frames and sends through its UDP transport. `WebAudioConnection` wraps the
  same Opus payload in the ZI v1 header and sends it to the gateway; the browser decodes Opus for AudioWorklet playback. The
  gateway does not adjust player volume.
- **Opus-only audio contract**: Sources use encoded audio; processing emits Opus in an Ogg container.
- **External resource caveat**: An `AudioResource` created outside ZiPlayer (for example with `createOpusAudioResource()`) may not
  have an inline volume transformer. Do not assume `Player.setVolume()` can modify it unless it was created with inline volume
  enabled.

`WebAudioConnection` can be attached or removed during playback without interrupting Discord Voice. Both connections subscribe to
the same `AudioPlayer`; no stream-output backend or secondary pacing layer is used.

## Common Mistakes to Avoid

- Do not treat `play()`, `connect()`, `insert()`, or playback controls as synchronous; await them and handle `false` or rejection.
- Do not pass a raw search string to `player.queue.add()`. Use `player.play()` or `player.insert()` for queries.
- Do not assume a string query works without a compatible search/stream plugin.
- Do not store your own playback state when the corresponding `Player` getter or queue API already exposes it.
- A player in `PlaybackMode.FORWARD` is a follower and cannot control playback. Unsubscribe it before attempting playback
  mutations.
- Avoid low-level exports (`Bus`, controller classes, action/query identifiers) in ordinary bot integration code; they are
  advanced extension points, not the standard Player API.

## Advanced Features: Internal Architecture

Read this section when modifying the core implementation or adding a feature that crosses controller boundaries. For application
integrations, the public API above is the intended contract.

### Architecture and Ownership

1. **`PlayerManager`** owns one global `Bus` and `FlowRegistry`, creates the shared controllers, and maps player IDs to facades.
2. **`Bus`** has two primitives: `emit`/`on` events and `reg`/`exec` handler chains with per-player lanes.
3. **Shared controllers** are process-wide. Per-player mutable state belongs in controller slots keyed by `playerId`.
4. **`Player`** is a facade over the flows and controllers. `EventBridge` (`src/player/EventBridge.ts`) turns Bus events into
   public events.

The Bus is defined in [`src/bus/`](src/bus/) and the built-in flows in [`src/flows/definitions/`](src/flows/definitions/).

### Hard Invariants

1. **Never edit generated output.** Edit TypeScript under `ziplayer/src/**`; `ziplayer/dist/` is generated by the build.
2. **Keep `Player.ts` a facade.** Do not add guild-specific playback, queue, audio, or filter state there.
3. **Keep lane semantics.** `play.start`, `stream.reposition`, and `seek` replace older runs; `filter.apply` queues. A replaced
   run rejects with `LANE_REPLACED` and must not clean up state that the newer run owns.
4. **Check the session after slow work.** Run `session.validate` after fetching a stream, before committing or playing it.
5. **Do not drop playing audio before its replacement exists.** Whoever suppresses a track end must release it if the
   operation fails, or the queue stops advancing.

### Bus Primitives (`src/bus/` & `src/flows/`)

| Primitive / Module | Purpose                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `Bus` (`src/bus/`) | Two primitives only: synchronous `emit`/`on` events and `reg`/`exec` chains with lanes    |
| `FlowRegistry`     | Declarative flows (`play.request`, `play.start`, `track.end`, `stream.reposition`, etc.)  |
| `EventBridge`      | Single bridge (`src/player/EventBridge.ts`) translating internal Bus events to public API |

### Controller Ownership (`src/controllers/`)

| Controller             | Owns or coordinates                                                               |
| ---------------------- | --------------------------------------------------------------------------------- |
| `QueueController`      | Queue, history, loop mode, autoplay, `willNext`, and `next.pick`                  |
| `PluginController`     | Adapts `SourcePlugin`/`BasePlugin` onto `search.resolve`, `stream.get`, `video.get`, `related.get` |
| `ResolveController`    | Normalizes `search.resolve` results and runs `trackMiddleware` in `track.load`    |
| `ConnectionController` | Discord `VoiceConnection` (at most 1) and `WebAudioConnection`s (`conn.*`)        |
| `PresenceController`   | Voice channel presence watching (`leaveOnEmpty`/`pauseOnEmpty`) and `idle.begin`  |
| `ForwardController`    | Leader/follower audio forwarding (`forward.subscribe` / `forward.unsubscribe`)    |
| `StreamController`     | Per-player `StreamInfo`, FFmpeg single-pass Ogg Opus filtering/seeking (`filter.*`) |
| `AudioController`      | `AudioPlayer`, `AudioResource` creation, volume/loudness, `audio.idle` -> `track.end` |
| `FadeController`       | `fade.in`, `fade.out`, `fade.watch`, and crossfade/smartTransition timing         |
| `PlayController`       | `input.normalize`, `play.pause`, `play.resume`, `play.stop`, `remote.exit`        |
| `FlowController`       | `session.validate`, `play.startOrSkip`, `skip`, and `previous`                                        |
| `RecoveryController`   | Stall watching (`recovery.watch`) and bounded `recovery.run` in lane `recovery`   |
| `PreloadController`    | Upcoming-track preload (`preload.run` / `preload.cancel`)                         |
| `TTSController`        | `tts.play` and `tts.stop` in lane `tts` (`queue` policy)                          |
| `SaveController`       | `save.audio` and `save.video` via `stream.get` / `video.get`                      |

See [`docs/FLOWS.md`](../docs/FLOWS.md) (generated via `node scripts/generate-flows-doc.mjs`) for the full flow graphs and registered handlers.

### Playback and Recovery Flow

1. `player.play()` runs the `play.request` flow: `input.normalize`, `search.resolve` for text queries, `queue.add`, then
   `conn.connect` and `play.start` when needed.
2. `play.start` opens a new session, loads the track, fetches and commits the stream, creates the resource and plays it, while
   `play.related` computes the next track and preloads it.
3. When the audio ends, `track.end` picks the next track.
4. `seek`, filter changes, and stall recovery rebuild the stream through `stream.reposition`. If that fails, the current audio
   keeps playing; if it has already stopped, `track.end` runs.

`play.request`, `play.next`, `track.end`, `skip`, and `previous` start tracks through `play.startOrSkip`: it retries a
failing track (`antiStuck.maxRetries`, `retryDelayMs`), then moves on, and gives up after `controlledSkipThreshold`
failures in a row. Each skipped track emits `playerError`. Continuing with `play()` / `playNext()` without a query does not
skip ahead; it throws.

### Forward Mode

- `Player.subscribeTo()` and `Player.unsubscribeForward()` are asynchronous and call `forward.subscribe` /
  `forward.unsubscribe`.
- `input.normalize` rejects `play`/`playNext` while following. Other mutating methods are not guarded there.

### Teardown Order

`player.destroy()` is idempotent and runs in this order:

1. Abort the player's active lanes.
2. Detach extensions.
3. Run the `player.destroy` flow.
4. Release controller slots (`controllers.detachPlayer`).
5. Remove the player from the manager and remove its listeners.

### Multi-Node Support (`@ziplayer/net`)

`net/` (`@ziplayer/net`, separate package) connects ZiPlayer processes over MQTT. Core only provides two hooks for it; keep them
stable:

- `PlayerManager.resolveStream(track, { fresh? })` resolves a normalized `StreamInfo` through the shared plugin manager without
  creating a player. The caller owns and must destroy the returned stream. Raw PCM is still rejected by `normalizeStreamInfo`.
- `Player.disconnect({ silent: true })` sends `connectionDisconnect` with `silent`, and `ConnectionController` then calls
  `connection.destroy(false)` so the Discord channel is **not** left. Plain `disconnect()` still leaves the channel.

Rules when touching connection, stream or extension code:

- A voice hand-off works by giving `player.connect()` a channel whose `guild.voiceAdapterCreator` relays gateway payloads to
  another node. Do not add a generic stream/output backend for this; `ConnectionController` must keep using
  `adapterCreator: channel.guild.voiceAdapterCreator`.
- The owner of a delegated player plays through `StreamInfo.remote` + `handle` (same contract as the Lavalink extension); keep
  that path free of connection or output checks.
- `ExtensionManager.provideStream` runs before plugins; `NetExtension` relies on it to pull audio from another node. It caches
  results by track, so single-use streams must return `cacheable: false` (`RawStreamInfo`); otherwise a replay gets a consumed
  stream and a later hand-off is bypassed by the cached entry.
- `StreamController` only forwards `stop()` to a remote handle and stays in REMOTE mode until the remote ends. `@ziplayer/net`
  therefore calls the public `Player.exitRemoteMode()` after a remote stop, on `reclaimVoice`, and when the executor disappears.
- Only compressed audio crosses the network: Opus containers (`webm/opus`, `ogg/opus`, `opus`) and `arbitrary` (what the official
  plugins return, demuxed by the receiver as usual). Raw PCM is refused. Peers cannot make a node fetch a URL.
- One process holds one `PlayerManager` (singleton), so tests for several nodes use in-memory transports in one process only with
  fake managers (see `tests/net_voice.test.js`), or separate processes with real managers.
- Tests: `tests/net_*.test.js` need `net/dist`; run `npm install --prefix net` once, then `npm test` builds it automatically.

## Core Development Checks

Follow the owning controller when changing behavior. Keep changes local, update relevant types/contracts when the public or Bus
API changes, and add focused tests for the affected behavior.

```powershell
npm run build --prefix ziplayer
node --test tests/flow_failure_regressions.test.js
npm test
```

The Node.js built-in test runner is used. Run the focused test for the changed slice first; run the full suite for broader
changes. Build output in `ziplayer/dist/` is generated and must not be edited by hand.
