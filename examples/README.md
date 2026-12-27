# ZiPlayer examples

New to ZiPlayer? Read them in order: `01` → `03`, then pick the topic you need.

## Run an example

From the repository root:

```bash
npm run setup                                  # build the local packages (once)
npm install --prefix examples/01-basic-bot
cd examples/01-basic-bot
node index.js                                  # needs DISCORD_TOKEN in .env
```

Some folders differ: `02` runs `npm run build && node dist/index.js`; `13` and `15` use `npm start` (see their READMEs). Bots that
read chat commands need the **Message Content** intent enabled in the Discord Developer Portal.

## Getting started

| Folder                                               | What it shows                                                                                     | Commands / docs                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`01-basic-bot`](01-basic-bot)                       | Smallest Discord music bot (JavaScript). Start here.                                              | `!play` `!skip` `!pause` `!resume` `!queue` `!volume` `!np` `!autoplay` `!stop` `!leave` |
| [`02-basic-bot-typescript`](02-basic-bot-typescript) | The same idea in TypeScript.                                                                      | `src/index.ts`                                                                           |
| [`03-full-commands`](03-full-commands)               | Most of the player and manager API as chat commands: queue, filters, seek, loop, plugins, lyrics. | `help` command                                                                           |
| [`04-search`](04-search)                             | Search without connecting to voice.                                                               |                                                                                          |

## Audio features

| Folder                                           | What it shows                                              | Commands / docs                             |
| ------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------- |
| [`05-audio-filters`](05-audio-filters)           | FFmpeg audio filters.                                      | `filter`, `removefilter`, `filters`, `help` |
| [`06-lyrics`](06-lyrics)                         | Synced lyrics with `lyricsExt`.                            | `play`, `skip`, `np`, ...                   |
| [`07-voice-commands-tts`](07-voice-commands-tts) | Listen in a voice channel with `voiceExt`, speak with TTS. | `join`, `say`, `play`                       |
| [`08-voice-tts-bot`](08-voice-tts-bot)           | A second voice + TTS bot with manager events.              | `join`, `tts`, `play`, `skip`, `stop`       |
| [`09-save-track`](09-save-track)                 | Save a track's audio to a file.                            |                                             |

## Integrations and advanced

| Folder                                                       | What it shows                                                                                                           | Commands / docs                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [`10-lavalink`](10-lavalink)                                 | Play through a Lavalink server with `lavalinkExt`.                                                                      | `join`, `play`, `skip`, `stop`                  |
| [`11-discord-player-adapter`](11-discord-player-adapter)     | Reuse discord-player / DisTube extractors through `@ziplayer/adapters`.                                                 |                                                 |
| [`12-bus-events`](12-bus-events)                             | Observe the `Bus` (`bus.on("*")`, `onTrace`) and patch flows (`flows.patch`) with a real bot & plugin.                  |                                                 |
| [`13-web-gateway`](13-web-gateway)                           | WebSocket gateway that plays in a browser with `@ziplayer/client`.                                                      | [README](13-web-gateway/README.md)              |
| [`14-desktop-app`](14-desktop-app)                           | Electron and Tauri integration references.                                                                              | [README](14-desktop-app/README.md)              |
| [`15-cluster-mqtt`](15-cluster-mqtt)                         | Multi-node cluster over MQTT with `@ziplayer/net`.                                                                      | [README](15-cluster-mqtt/README.md)             |
| [`16-slash-commands`](16-slash-commands)                     | Discord Slash Commands (`/play`, `/queue`, ...) with live autocomplete and `AttachmentsPlugin`.                         | [README](16-slash-commands/README.md)           |
| [`17-smart-audio-pipeline`](17-smart-audio-pipeline)         | Preload, crossfade, smart transitions, loudness normalization, anti-stuck recovery, and `trackMiddleware`.              | [README](17-smart-audio-pipeline/README.md)     |
| [`18-ai-autoplay-and-infinity`](18-ai-autoplay-and-infinity) | `AiAutoplayExtension` (Gemini), `richPresenceExt`, and `@ziplayer/infinity` (`InfinityPlugin`) multi-platform playback. | [README](18-ai-autoplay-and-infinity/README.md) |

## Snippets

Single files to read and copy from; they are not standalone projects.

| File                                                  | What it shows                              |
| ----------------------------------------------------- | ------------------------------------------ |
| [`custom-plugin.ts`](snippets/custom-plugin.ts)       | Write your own source plugin.              |
| [`custom-extension.ts`](snippets/custom-extension.ts) | Write your own extension.                  |
| [`bus-and-flows.ts`](snippets/bus-and-flows.ts)       | Patch and define flows, listen to the bus. |
| [`bilibili.ts`](snippets/bilibili.ts)                 | Use the Bilibili plugin.                   |
| [`search-cache.js`](snippets/search-cache.js)         | Repeat a search and compare timings.       |
