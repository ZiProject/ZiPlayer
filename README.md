## Overview

**ZiPlayer** is a modular audio player monorepo built around `@discordjs/voice` and Opus streaming. It provides queue
orchestration, smart preloading, PCM audio mixing with crossfade transitions and priority TTS ducking, anti-stuck recovery, FFmpeg
filter chains, browser WebAudio Opus streaming (`@ziplayer/client`), and distributed MQTT playback/voice relay (`@ziplayer/net`).

## Project Structure

| Directory     | Package               | Description                                                                                  |
| ------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `ziplayer/`   | `ziplayer`            | Core player (`PlayerManager`, `Player`, controllers, audio pipeline)                         |
| `plugins/`    | `@ziplayer/plugin`    | Official source and search plugins                                                           |
| `extensions/` | `@ziplayer/extension` | Player extensions                                                                            |
| `net/`        | `@ziplayer/net`       | Distributed MQTT audio and Discord voice relay mesh                                          |
| `client/`     | `@ziplayer/client`    | Browser Opus receiver (AudioWorklet, zero Node.js APIs)                                      |
| `adapters/`   | `@ziplayer/adapters`  | Platform/framework adapters                                                                  |
| `infinity/`   | `@ziplayer/infinity`  | Infinity integration package                                                                 |
| `examples/`   | —                     | Usage examples (including `examples/13-web-gateway/` WebSocket gateway)                      |
| `page/`       | `ziplayer-docs`       | Documentation website                                                                        |
| `tests/`      | —                     | Unit, regression, and integration tests                                                      |
| `graphify/`   | —                     | Local AST knowledge graph (`graph.json`, `GRAPH_REPORT.md`, `graph.html`, `GRAPH_TREE.html`) |

## Getting Started & Building the Project

### Prerequisites

- **Node.js** (with `npm`)
- **FFmpeg** (only required at runtime for audio filters or seeking on non-seekable streams)

### Build Core & Main Workspace Packages

From the repository root:

```bash
# Install dependencies and build ziplayer, plugins, extensions, and net
npm run setup
```

You can also build individual packages from root:

```bash
npm run build:core        # Install & build ziplayer
npm run build:core:fast   # Fast rebuild of ziplayer
npm run build:plugins     # Install & build @ziplayer/plugin
npm run build:extensions  # Install & build @ziplayer/extension
npm run build:net         # Install & build @ziplayer/net
```

To build the remaining TypeScript packages (`adapters`, `infinity`):

```bash
npm install --prefix adapters && npm run build --prefix adapters
npm install --prefix infinity && npm run build --prefix infinity
```

To run the documentation site (`page/`):

```bash
npm run web:dev     # Start dev server
npm run web:build   # Production build
npm run web:start   # Serve production build
```

### Testing & Formatting

```bash
npm test                                # Build core if needed and run root tests
npm run test:integration                # Run plugin and extension integration tests
npm test --prefix client                # Run browser receiver tests
npm test --prefix examples/13-web-gateway      # Run gateway handoff tests
npm run format:check                    # Check Prettier formatting
```

## 📚 Resources

- Examples: [https://github.com/ZiProject/ZiPlayer/tree/main/examples](https://github.com/ZiProject/ZiPlayer/tree/main/examples)
- GitHub: [https://github.com/ZiProject/ZiPlayer](https://github.com/ZiProject/ZiPlayer)
- npm: [https://www.npmjs.com/package/ziplayer](https://www.npmjs.com/package/ziplayer)

<img width="1175" height="305" alt="logo" src="https://raw.githubusercontent.com/ZiProject/ZiPlayer/refs/heads/main/publish/logo.png" />
<img width="2172" height="724" alt="ZiPlayer NET" src="https://github.com/user-attachments/assets/5247fd4b-dbe0-4702-beb9-ef6eecdca569" />

---

## 📄 License

MIT License
