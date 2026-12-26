# Graph Report - ZiPlayer  (2026-12-21)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 2497 nodes · 5706 edges · 111 communities (87 shown, 24 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 448 edges (avg confidence: 0.88)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `19337fd9`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15
- Community 16
- Community 17
- Community 18
- Community 19
- Community 20
- Community 21
- Community 22
- Community 23
- Community 24
- Community 25
- Community 26
- Community 27
- Community 28
- Community 29
- Community 30
- Community 31
- Community 32
- Community 33
- Community 34
- Community 35
- Community 36
- Community 37
- Community 38
- Community 39
- Community 40
- Community 41
- Community 42
- Community 43
- Community 44
- Community 45
- Community 46
- Community 47
- Community 48
- Community 49
- Community 50
- Community 51
- Community 52
- Community 53
- Community 54
- Community 55
- Community 56
- Community 57
- Community 58
- Community 59
- Community 60
- Community 61
- Community 62
- Community 63
- Community 64
- Community 65
- Community 66
- Community 67
- Community 68
- Community 69
- Community 70
- Community 71
- Community 72
- Community 73
- Community 74
- Community 75
- Community 76
- Community 77
- Community 78
- Community 79
- Community 80
- Community 81
- Community 82
- Community 83
- Community 84
- Community 85
- Community 86
- Community 87
- Community 89
- Community 90
- Community 91
- Community 92
- Community 93
- Community 94
- Community 95
- Community 96
- Community 97
- Community 98
- Community 99
- Community 100
- Community 101
- Community 102
- Community 103
- Community 104
- Community 105
- Community 106
- Community 108
- Community 109
- Community 110

## God Nodes (most connected - your core abstractions)
1. `Player` - 117 edges
2. `Bus` - 84 edges
3. `Track` - 84 edges
4. `PlayerManager` - 54 edges
5. `NetNode` - 47 edges
6. `StreamInfo` - 47 edges
7. `PluginManager` - 46 edges
8. `BusOwner` - 44 edges
9. `ExtensionManager` - 44 edges
10. `WebAudioConnection` - 41 edges

## Surprising Connections (you probably didn't know these)
- `voiceExt (Speech‑to‑Text)` --references--> `PlayerManager`  [INFERRED]
  extensions/README.md → ziplayer/src/player/PlayerManager.ts
- ``provide(plugin, options?)`` --references--> `BasePlugin`  [INFERRED]
  adapters/README.md → ziplayer/src/plugins/BasePlugin.ts
- `Writing Your Own Plugin` --references--> `BasePlugin`  [INFERRED]
  plugins/README.md → ziplayer/src/plugins/BasePlugin.ts
- ``search(query: string, requestedBy: string): Promise<SearchResult>`` --references--> `Track`  [INFERRED]
  infinity/README.md → ziplayer/src/types/ziplayer.ts
- `Multi-Node Support (`@ziplayer/net`)` --references--> `NetExtension`  [INFERRED]
  ziplayer/AGENTS.md → net/src/ext/NetExtension.ts

## Import Cycles
- 2-file cycle: `ziplayer/src/types/extension.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/extension.ts`

## Communities (111 total, 24 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.07
Nodes (34): Bus, fmtPlayer(), HandlerEntry, LaneState, lastDefined(), ListenerEntry, now(), raceAbort() (+26 more)

### Community 1 - "Community 1"
Cohesion: 0.08
Nodes (16): Create a node and pin peers, Debugging what goes over MQTT, Detailed guide, How the nodes work together, Install and configure MQTT, Lifecycle and errors, Notes and limits, Provide search and streams (+8 more)

### Community 2 - "Community 2"
Cohesion: 0.06
Nodes (25): Audio Spectrum and Audio React (Visualizers), Configuring `analyserOptions`, Control messages, Desktop Audio Support (Electron and Tauri), Electron Integration, Events, In-Browser Opus Decoding, Install and use (+17 more)

### Community 3 - "Community 3"
Cohesion: 0.05
Nodes (53): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.19.0, bgutils-js@^4.0.3 (+45 more)

### Community 4 - "Community 4"
Cohesion: 0.06
Nodes (3): Player, PlayerSession, ProgressBarOptions

### Community 5 - "Community 5"
Cohesion: 0.08
Nodes (38): RFC-6716, createOpusAudioResource(), CreateOpusAudioResourceOptions, demuxOggOpusToPackets(), demuxWebmOpusToPackets(), getOpusPacketDurationMs(), pipeWithOwnership(), validateOpusPacketDuration() (+30 more)

### Community 6 - "Community 6"
Cohesion: 0.06
Nodes (40): API, Basic setup, `canHandle(query: string): boolean`, `extractPlaylist(url: string, requestedBy: string): Promise<Track[]>`, `getFallback(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, `getStream(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, How It Works, Installation (+32 more)

### Community 7 - "Community 7"
Cohesion: 0.09
Nodes (30): HandshakeContext, fingerprint(), GeneratedIdentity, generateIdentity(), loadIdentity(), loadOrCreateIdentity(), NetRole, NodeIdentity (+22 more)

### Community 8 - "Community 8"
Cohesion: 0.05
Nodes (46): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.13.5, @google/generative-ai@^0.24.1 (+38 more)

### Community 9 - "Community 9"
Cohesion: 0.11
Nodes (16): BilibiliPlugin, BilibiliPluginOptions, buvidFp(), cleanTitle(), durationToMS(), ENTITIES, EXCLIMBWUZHI_TEMPLATE, fixUrl() (+8 more)

### Community 10 - "Community 10"
Cohesion: 0.08
Nodes (11): Controller Ownership (`src/controllers/`), FlowController, ControllerSet, createControllers(), PresenceController, RecoveryController, ResolveController, attachDestroyHook() (+3 more)

### Community 11 - "Community 11"
Cohesion: 0.12
Nodes (29): ExecMode, LaneSpec, code(), emit(), exec(), flow(), FlowBuilder, connConnectFlow (+21 more)

### Community 12 - "Community 12"
Cohesion: 0.09
Nodes (20): BaseExtension, PlayerEvent, PlayerEventType, ExtensionMetadata, invokableExtensionMethods, PlayerDebugLevel, PlayerEventTraceInfo, ExtensionAfterPlayPayload (+12 more)

### Community 13 - "Community 13"
Cohesion: 0.09
Nodes (10): TracedTransport, MemoryBroker, MemoryTransport, Subscription, MqttTransport, MqttTransportOptions, MessageHandler, PublishOptions (+2 more)

### Community 14 - "Community 14"
Cohesion: 0.05
Nodes (41): allowScripts, ffmpeg-static, author, bugs, url, description, devDependencies, @types/node@^20.0.0 (+33 more)

### Community 15 - "Community 15"
Cohesion: 0.06
Nodes (40): bugs, url, description, devDependencies, aedes@^0.51.3, @discordjs/voice@^0.19.2, mqtt@^5.16.1, @types/node@^20.0.0 (+32 more)

### Community 16 - "Community 16"
Cohesion: 0.14
Nodes (5): BasePlugin, abortError(), joinFlight(), PluginManager, PluginManagerOptions

### Community 17 - "Community 17"
Cohesion: 0.06
Nodes (35): allowScripts, esbuild@0.27.7, ffmpeg-static, file:../../plugins, file:../ziplayer, @ziplayer/plugin, dependencies, @discordjs/voice@^0.19.2 (+27 more)

### Community 18 - "Community 18"
Cohesion: 0.07
Nodes (17): Singleton Access (Recommended), 🚀 Basic Usage, 💬 Community & Support, 📡 Events Reference, 📦 Installation, 📄 License, Manual Player Setup & Controls, One-Line Play with `manager.play()` (+9 more)

### Community 19 - "Community 19"
Cohesion: 0.08
Nodes (22): ConnectionSlot, QueueEntry, PlayerHandle, isRequester(), normalizeTrackMetadata(), AudioFilter, SourcePluginLike, ForwardHealthStatus (+14 more)

### Community 21 - "Community 21"
Cohesion: 0.10
Nodes (20): allocateLocalPort(), azmqSupportCache, buildZmtpGreeting(), buildZmtpReadyReq(), buildZmtpReqFrames(), FfmpegVolumeControl, probeAzmqSupport(), assertSafeMediaUrl() (+12 more)

### Community 22 - "Community 22"
Cohesion: 0.14
Nodes (5): Discord Rich Presence Extension, Options (SpeechOptions), isValidHttpUrl(), richPresenceExt, sanitizeString()

### Community 23 - "Community 23"
Cohesion: 0.10
Nodes (16): Queue, AudioSlot, RegisteredPlugin, PreloadEntry, StreamCacheEntry, ManagedStream, StreamManagerOptions, RelatedTracksOptions (+8 more)

### Community 24 - "Community 24"
Cohesion: 0.10
Nodes (4): AiAutoplayExtension, state, PcmStream, voiceExt

### Community 25 - "Community 25"
Cohesion: 0.10
Nodes (19): createOutputStream(), createSabrStream(), createSabrVideoStream(), encryptRequest(), getClientInfo(), getExtensionFromMimeType(), getOnesiePlayerResponse(), getYouTubeTVClientConfig() (+11 more)

### Community 26 - "Community 26"
Cohesion: 0.13
Nodes (4): AudioController, FadeController, getBufferedMs(), sleep()

### Community 27 - "Community 27"
Cohesion: 0.10
Nodes (21): Search the cluster, NetExtension, dedupeNetTracks(), DEFAULT_SEARCH_ALIASES, importWireResult(), MAX_IMPORTED_TRACKS, MAX_QUERY_CHARS, NetSearchOptions (+13 more)

### Community 28 - "Community 28"
Cohesion: 0.16
Nodes (5): NodeManager, WebSocketHandler, InternalNode, LavalinkExtOptions, LavalinkNodeOptions

### Community 29 - "Community 29"
Cohesion: 0.07
Nodes (30): allowScripts, ffmpeg-static, author, bugs, url, dependencies, ziplayer@^0.2.6, description (+22 more)

### Community 31 - "Community 31"
Cohesion: 0.07
Nodes (13): BassEnergyOptions, DecodedOpusFrame, DecodedPcmFrame, FrequencyBandOptions, OpusDecoderAdapter, WebAudioAnalyserOptions, WebAudioClient, WebAudioClientEventMap (+5 more)

### Community 32 - "Community 32"
Cohesion: 0.27
Nodes (6): BusOwner, ExecContext, ForwardEntry, PresenceSlot, RecoverySlot, PlayFlowState

### Community 33 - "Community 33"
Cohesion: 0.12
Nodes (14): LyricsLine, LyricsOptions, LyricsPlayerBinding, LyricsResult, LyricsSchedule, DiscordRpcUser, OPCODES, RichPresenceOptions (+6 more)

### Community 34 - "Community 34"
Cohesion: 0.09
Nodes (14): createWorkletSource(), decodeOpusFrame(), getBassEnergy(), getFrequencyBands(), MAX_PENDING_OPUS_FRAMES, parseAudioConfig(), WEB_AUDIO_CHANNELS, WEB_AUDIO_FRAME_HEADER_BYTES (+6 more)

### Community 36 - "Community 36"
Cohesion: 0.14
Nodes (3): clamp16(), PcmCrossfadeMixer, Slot

### Community 38 - "Community 38"
Cohesion: 0.16
Nodes (18): b64(), deriveKeys(), HandshakeError, HandshakeInitiator, HandshakeResponder, HandshakeResult, hsNonce(), importRawPublic() (+10 more)

### Community 39 - "Community 39"
Cohesion: 0.17
Nodes (7): Hs1, Hs2, Hs3, NetNode, AudioFrame, decodePlainAudio(), sessionIdOf()

### Community 40 - "Community 40"
Cohesion: 0.13
Nodes (9): resolveFfmpegExecutable(), ALLOWED_FILTERS, isSafeCustomFilter(), PlayerStreamSlot, resolveFilterInput(), StreamController, PREDEFINED_FILTERS, inferStreamType() (+1 more)

### Community 41 - "Community 41"
Cohesion: 0.12
Nodes (14): wait(), LavalinkEventMessage, LavalinkLoadResponse, LavalinkLoadType, LavalinkPlayerInfo, LavalinkPlayerUpdateMessage, LavalinkPlaylistData, LavalinkReadyMessage (+6 more)

### Community 42 - "Community 42"
Cohesion: 0.11
Nodes (11): music-metadata@^11.12.3, AttachmentsPluginOptions, { getTracks, getPreview }, spotifyPreview, spotifyTrack, TTSConfig, TTSPluginOptions, createPluginDebugLogger() (+3 more)

### Community 43 - "Community 43"
Cohesion: 0.14
Nodes (9): validateFlow(), applyPatches(), cloneFlow(), cloneNodes(), Entry, FlowRegistry, PatchFn, stepList() (+1 more)

### Community 45 - "Community 45"
Cohesion: 0.16
Nodes (18): DPQueryResolver, DPQueryType, extractorsFromContainer(), hasZiPlayerPluginShape(), isConstructor(), isDistubePlugin(), isDistubePluginClass(), isDPExtractor() (+10 more)

### Community 46 - "Community 46"
Cohesion: 0.11
Nodes (3): PlayerStateManager, VoiceHandler, LavalinkPlayerState

### Community 47 - "Community 47"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+14 more)

### Community 48 - "Community 48"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames, lib (+14 more)

### Community 50 - "Community 50"
Cohesion: 0.09
Nodes (21): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+13 more)

### Community 51 - "Community 51"
Cohesion: 0.10
Nodes (15): OpusDecoderAdapter, dependencies, opus-decoder@^0.7.12, description, engines, node, exports, files (+7 more)

### Community 52 - "Community 52"
Cohesion: 0.14
Nodes (7): DiscordPlayerExtractor, DiscordPlayerExtractorAdapter, dpResolve(), dpTrackToZiTrack(), getDPQueryResolver(), getDPQueryType(), mapToSearchType()

### Community 53 - "Community 53"
Cohesion: 0.10
Nodes (19): Adding a new plugin, CI & reviews, Code of Conduct, Commit style & branches, Contributing to ZiPlayer, Design principles, Development setup, Documentation (+11 more)

### Community 55 - "Community 55"
Cohesion: 0.23
Nodes (16): abortable(), lastDefined(), message(), resolveTimeout(), runCode(), runEmit(), runExec(), runFlow() (+8 more)

### Community 56 - "Community 56"
Cohesion: 0.10
Nodes (19): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+11 more)

### Community 57 - "Community 57"
Cohesion: 0.11
Nodes (3): SourceExtension, SearchOptions, SearchResult

### Community 58 - "Community 58"
Cohesion: 0.12
Nodes (5): abortFlights(), createPluginRuntime(), evictOldest(), TtlCache, TtlCacheEntry

### Community 59 - "Community 59"
Cohesion: 0.11
Nodes (17): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module (+9 more)

### Community 60 - "Community 60"
Cohesion: 0.11
Nodes (16): Repository structure, User-facing behavior, Validation, ZiPlayer repository guide for coding agents, 1. Install Graphify, 2. Build / Rebuild the Graph, 3. Query & Inspect, Build Core & Main Workspace Packages (+8 more)

### Community 61 - "Community 61"
Cohesion: 0.19
Nodes (9): attachEventBridge(), EventBridgeHost, PlayerHost, PlayerWebAudioRegistration, ExtendedPlayerManagerOptions, FlowPatchFn, getGlobalManager(), PlayerManagerOptions (+1 more)

### Community 62 - "Community 62"
Cohesion: 0.21
Nodes (8): Option 2: Patch dynamically at runtime & revert, Patching Built-in Flows (`options.flows` & `manager.flows.patch`), asArray(), collectIds(), find(), FlowPatcher, Location, Node

### Community 63 - "Community 63"
Cohesion: 0.19
Nodes (15): BAD_KEYWORDS, dedupeTracks(), disposeLateStream(), ExtractedMediaId, extractMediaId(), Flight, getContentQualityScore(), levenshtein() (+7 more)

### Community 64 - "Community 64"
Cohesion: 0.23
Nodes (7): aead(), nonce(), ReplayWindow, SecureChannel, SecureChannelOptions, SessionError, unaead()

### Community 65 - "Community 65"
Cohesion: 0.22
Nodes (3): PreloadController, createEmptyEntry(), QueueController

### Community 66 - "Community 66"
Cohesion: 0.17
Nodes (7): isTrackObject(), PlayController, PlaySlot, PlaybackMode, FORWARD, NATIVE, REMOTE

### Community 67 - "Community 67"
Cohesion: 0.14
Nodes (10): Adapter Classes (advanced), API, How detection works, Installation, `provide(plugin, options?)`, Quick Start, Writing a custom adapter, @ziplayer/adapters (+2 more)

### Community 68 - "Community 68"
Cohesion: 0.13
Nodes (14): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, lib, module, outDir, rootDir (+6 more)

### Community 69 - "Community 69"
Cohesion: 0.14
Nodes (11): 3. Component Architecture, Current Features, Installation, Lavalink Process Extension, License, Player-scoped extensions and Bus events, Quick Start, Requirements & Tips (+3 more)

### Community 70 - "Community 70"
Cohesion: 0.20
Nodes (10): KIND, AUDIO_FLAG_EOS, AUDIO_HEADER_BYTES, encodePlainAudio(), topics, RemoteStream, DEFAULT_ALLOWED_STREAM_TYPES, fetchUrl() (+2 more)

### Community 72 - "Community 72"
Cohesion: 0.21
Nodes (4): buildGenericTrack(), DistubePlugin, DistubePluginAdapter, fetchHttpResponse()

### Community 73 - "Community 73"
Cohesion: 0.15
Nodes (12): AttachmentsPlugin, Included Plugins, Installation, License, Quick Start, Requirements, SoundCloudPlugin, SpotifyPlugin (+4 more)

### Community 74 - "Community 74"
Cohesion: 0.15
Nodes (13): libsodium-wrappers, lru-cache, @snazzah/davey, dependencies, @discordjs/voice@^0.19.2, ffmpeg-static@^5.3.0, libsodium-wrappers@^0.8.4, lru-cache@^11.5.2 (+5 more)

### Community 75 - "Community 75"
Cohesion: 0.15
Nodes (9): Advanced Features: Internal Architecture, Architecture and Ownership, Bus Primitives (`src/bus/` & `src/flows/`), Forward Mode, Hard Invariants, Multi-Node Support (`@ziplayer/net`), Playback and Recovery Flow, Teardown Order (+1 more)

### Community 76 - "Community 76"
Cohesion: 0.15
Nodes (12): bugs, url, description, engines, node, files, homepage, keywords (+4 more)

### Community 79 - "Community 79"
Cohesion: 0.17
Nodes (12): Common Mistakes to Avoid, Core Development Checks, Everyday Player API, Lifecycle and Configuration, Playback, Quick Start, Start With the Public API, State and Events (+4 more)

### Community 81 - "Community 81"
Cohesion: 0.30
Nodes (4): BranchBuilder, NodeListBuilder, Run, FlowState

### Community 82 - "Community 82"
Cohesion: 0.35
Nodes (4): getEncoded(), isUrl(), TrackResolver, LavalinkRawTrack

### Community 83 - "Community 83"
Cohesion: 0.38
Nodes (10): CachedMinter, clearCachedMinter(), createMinter(), getCachedMinter(), getYouTubeWebPoMinter(), mintYouTubePoToken(), mintYouTubePoTokenBytes(), resetYouTubeBotGuard() (+2 more)

### Community 85 - "Community 85"
Cohesion: 0.29
Nodes (3): instantiatePlugin(), matchesPluginFilter(), PluginController

### Community 86 - "Community 86"
Cohesion: 0.20
Nodes (8): `conn.connect`, `play.next`, `play.request`, `play.start`, `player.destroy`, `stream.reposition`, `track.end`, ZiPlayer Flows

### Community 91 - "Community 91"
Cohesion: 0.22
Nodes (9): esbuild, devDependencies, esbuild@^0.28.2, tsup@^8.5.1, @types/node@^20.0.0, typescript@^5.0.0, tsup, @types/node (+1 more)

### Community 92 - "Community 92"
Cohesion: 0.32
Nodes (3): debug(), DiscordPlayerContainerAdapter, instantiatePlugin()

### Community 94 - "Community 94"
Cohesion: 0.38
Nodes (7): isHlsManifestUrl(), isNodeReadable(), resolveFfmpegBinary(), resolveStreamPayload(), spawnFfmpegInput(), toReadable(), urlToReadable()

### Community 97 - "Community 97"
Cohesion: 0.29
Nodes (5): 🧩 Advanced Usage: Bus, Patching & Custom Flows, Building & Running Custom Flows (`flow(...)`), Bus Handlers & Event Listeners, Default Flows Overview, Distributed Audio & Voice Relay (`@ziplayer/net`)

### Community 99 - "Community 99"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 100 - "Community 100"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 101 - "Community 101"
Cohesion: 0.40
Nodes (3): ⚙️ Configuration Reference, `PlayerManagerOptions`, `PlayerOptions`

### Community 103 - "Community 103"
Cohesion: 0.50
Nodes (3): main(), plugin, track

### Community 104 - "Community 104"
Cohesion: 0.50
Nodes (3): Reporting a Vulnerability, Security Policy, Supported Versions

### Community 105 - "Community 105"
Cohesion: 0.50
Nodes (4): allowScripts, esbuild@0.27.7, esbuild@0.28.2, ffmpeg-static

### Community 108 - "Community 108"
Cohesion: 0.67
Nodes (3): overrides, prism-media, opusscript

### Community 109 - "Community 109"
Cohesion: 0.67
Nodes (3): repository, type, url

## Knowledge Gaps
- **4 isolated node(s):** `RFC-6716`, `NATIVE`, `REMOTE`, `FORWARD`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 719 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **24 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `stream` connect `Community 42` to `Community 33`, `Community 35`, `Community 8`, `Community 40`, `Community 45`, `Community 19`, `Community 23`, `Community 25`?**
  _High betweenness centrality (0.172) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `Player` (e.g. with `User-facing behavior` and `Player-scoped extensions and Bus events`) actually correct?**
  _`Player` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-6716`, `NATIVE`, `REMOTE` to the rest of the system?**
  _4 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.07365967365967366 - nodes in this community are weakly interconnected._
- **Why does `Bus` connect `Community 0` to `Community 2`, `Community 4`, `Community 5`, `Community 10`, `Community 12`, `Community 18`, `Community 19`, `Community 26`, `Community 32`, `Community 40`, `Community 43`, `Community 55`, `Community 61`, `Community 65`, `Community 66`, `Community 75`, `Community 79`, `Community 80`, `Community 81`, `Community 84`, `Community 85`, `Community 86`?**
  _High betweenness centrality (0.066) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `Bus` (e.g. with `ZiPlayer Flows` and `Architecture and Ownership`) actually correct?**
  _`Bus` has 6 INFERRED edges - model-reasoned connections that need verification._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.07676767676767676 - nodes in this community are weakly interconnected._