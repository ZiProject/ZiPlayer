# Graph Report - ZiPlayer  (2026-11-30)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 3002 nodes · 7926 edges · 128 communities (84 shown, 44 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 623 edges (avg confidence: 0.87)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `d93e1602`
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
- Community 88
- Community 89
- Community 90
- Community 93
- Community 94
- Community 95
- Community 96
- Community 97
- Community 98
- Community 99
- Community 101
- Community 102
- Community 103
- Community 104
- Community 105
- Community 106
- Community 107
- Community 108
- Community 109
- Community 110
- Community 111
- Community 112
- Community 113
- Community 115
- Community 116
- Community 117
- Community 118
- Community 119
- Community 120
- Community 121
- Community 122
- Community 123
- Community 124
- Community 125
- Community 126
- Community 127

## God Nodes (most connected - your core abstractions)
1. `Track` - 229 edges
2. `Player` - 174 edges
3. `Bus` - 141 edges
4. `PlayerManager` - 95 edges
5. `PlaybackSession` - 70 edges
6. `StreamInfo` - 68 edges
7. `QueueState` - 63 edges
8. `PlaybackController` - 61 edges
9. `PluginManager` - 61 edges
10. `ExtensionManager` - 59 edges

## Surprising Connections (you probably didn't know these)
- `Control messages` --references--> `WebAudioConnection`  [INFERRED]
  client/README.md → ziplayer/src/output/WebAudioConnection.ts
- ``provide(plugin, options?)`` --references--> `BasePlugin`  [INFERRED]
  adapters/README.md → ziplayer/src/plugins/BasePlugin.ts
- `Writing Your Own Plugin` --references--> `BasePlugin`  [INFERRED]
  plugins/README.md → ziplayer/src/plugins/BasePlugin.ts
- `voiceExt (Speech‑to‑Text)` --references--> `PlayerManager`  [INFERRED]
  extensions/README.md → ziplayer/src/structures/PlayerManager.ts
- ``search(query: string, requestedBy: string): Promise<SearchResult>`` --references--> `Track`  [INFERRED]
  infinity/README.md → ziplayer/src/types/ziplayer.ts

## Import Cycles
- 2-file cycle: `ziplayer/src/structures/Bus.ts -> ziplayer/src/types/bus.ts -> ziplayer/src/structures/Bus.ts`
- 2-file cycle: `ziplayer/src/types/bus.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/bus.ts`
- 2-file cycle: `ziplayer/src/types/controller.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/controller.ts`
- 2-file cycle: `ziplayer/src/types/extension.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/extension.ts`
- 3-file cycle: `ziplayer/src/structures/Player.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/ziplayer.ts -> ziplayer/src/structures/Player.ts`
- 5-file cycle: `ziplayer/src/structures/Bus.ts -> ziplayer/src/types/bus.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/ziplayer.ts -> ziplayer/src/structures/Player.ts -> ziplayer/src/structures/Bus.ts`

## Communities (128 total, 44 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.05
Nodes (55): BusLatencyTrace, DEBUG_PRIORITY, BusRequestError, createPlayerRequestId(), DEFAULT_BUS_ACK_TIMEOUT_MS, DistributiveOmit, OUTPUT_TO_REQUEST_TYPE, RequestContract (+47 more)

### Community 1 - "Community 1"
Cohesion: 0.07
Nodes (5): QueueState, TTSQueueItem, PlayerRpcMap, LoopMode, Track

### Community 3 - "Community 3"
Cohesion: 0.15
Nodes (27): stream, ForwardState, NO_TRANSITION, QueueInsertRequest, reportStreamError(), ResourceRefreshState, BusHandleContext, BUS_EVENT (+19 more)

### Community 4 - "Community 4"
Cohesion: 0.05
Nodes (42): API, Basic setup, `canHandle(query: string): boolean`, `extractPlaylist(url: string, requestedBy: string): Promise<Track[]>`, `getFallback(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, `getStream(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, How It Works, Installation (+34 more)

### Community 5 - "Community 5"
Cohesion: 0.07
Nodes (18): Create a node and pin peers, Debugging what goes over MQTT, Detailed guide, How the nodes work together, Install and configure MQTT, Lifecycle and errors, Notes and limits, Provide search and streams (+10 more)

### Community 6 - "Community 6"
Cohesion: 0.07
Nodes (7): StreamController, StreamState, PreloadManagerDeps, StreamManager, ActiveStream, ManagedStream, StreamControllerOptions

### Community 7 - "Community 7"
Cohesion: 0.08
Nodes (9): FilterController, FilterEngine, isSafeCustomFilter(), SaveController, FilterControllerResourcePort, AudioFilter, PREDEFINED_FILTERS, FilterControllerOptions (+1 more)

### Community 8 - "Community 8"
Cohesion: 0.08
Nodes (19): AntiStuckController, AntiStuckState, clearTimer(), delay(), getRetryCount(), recover(), reset(), trackKey() (+11 more)

### Community 9 - "Community 9"
Cohesion: 0.05
Nodes (49): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.19.0, bgutils-js@^4.0.3 (+41 more)

### Community 10 - "Community 10"
Cohesion: 0.09
Nodes (28): lru-cache, PlaybackPlayController, selectPlaybackTracks(), PlayerQueue, ExtensionMetadata, invokableExtensionMethods, isRequester(), normalizeTrackMetadata() (+20 more)

### Community 11 - "Community 11"
Cohesion: 0.05
Nodes (32): Common Mistakes to Avoid, Core Development Checks, Everyday Player API, Lifecycle and Configuration, Playback, Queue, Quick Start, Singleton Access (Recommended) (+24 more)

### Community 12 - "Community 12"
Cohesion: 0.09
Nodes (3): PlayerManager, SharedControllerSet, PlaybackMirrorOptions

### Community 13 - "Community 13"
Cohesion: 0.08
Nodes (12): nowMs(), PlayerEventBridge, PlayerEventBridgeSlot, PlayerEventDebug, describeEvent(), fingerprintEvent(), sequenceByEvent, traceEvent() (+4 more)

### Community 14 - "Community 14"
Cohesion: 0.10
Nodes (32): Search the cluster, NodeIdentity, TrustedPeer, NetExtension, NetNodeOptions, planRoute(), PlanRouteInput, RoutePeer (+24 more)

### Community 15 - "Community 15"
Cohesion: 0.05
Nodes (46): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.13.5, @google/generative-ai@^0.24.1 (+38 more)

### Community 16 - "Community 16"
Cohesion: 0.08
Nodes (8): PreloadController, PreloadState, newStreamSlot(), PreloadManager, PreloadPlayerSlot, PlayerEventArgsMap, PromotedPreload, StreamSlot

### Community 17 - "Community 17"
Cohesion: 0.11
Nodes (16): BilibiliPlugin, BilibiliPluginOptions, buvidFp(), cleanTitle(), durationToMS(), ENTITIES, EXCLIMBWUZHI_TEMPLATE, fixUrl() (+8 more)

### Community 18 - "Community 18"
Cohesion: 0.13
Nodes (6): SearchState, BasePlugin, abortError(), joinFlight(), PluginManager, SearchResult

### Community 19 - "Community 19"
Cohesion: 0.09
Nodes (22): KIND, formatNetDebug(), hexPreview(), NetDebugEvent, NetDebugKind, NetDebugLayer, redact(), NetNode (+14 more)

### Community 20 - "Community 20"
Cohesion: 0.09
Nodes (10): TracedTransport, MemoryBroker, MemoryTransport, Subscription, MqttTransport, MqttTransportOptions, MessageHandler, PublishOptions (+2 more)

### Community 21 - "Community 21"
Cohesion: 0.05
Nodes (41): allowScripts, ffmpeg-static, author, bugs, url, description, devDependencies, @types/node@^20.0.0 (+33 more)

### Community 22 - "Community 22"
Cohesion: 0.09
Nodes (32): RFC-6716, resolveFfmpegExecutable(), createOpusAudioResource(), CreateOpusAudioResourceOptions, demuxOggOpusToPackets(), demuxWebmOpusToPackets(), getOpusPacketDurationMs(), pipeWithOwnership() (+24 more)

### Community 23 - "Community 23"
Cohesion: 0.06
Nodes (40): bugs, url, description, devDependencies, aedes@^0.51.3, @discordjs/voice@^0.19.2, mqtt@^5.16.1, @types/node@^20.0.0 (+32 more)

### Community 24 - "Community 24"
Cohesion: 0.11
Nodes (9): ConnectionController, ConnectionSlot, BusDispatchOptions, createPlayerSessionId(), BUS_REQUEST, PlayerConnectionInput, PlayerRequestId, PlayerSessionId (+1 more)

### Community 26 - "Community 26"
Cohesion: 0.08
Nodes (35): ResolvedOptions, ActiveResourceState, defaults, VolumeState, BUS_OUTPUT_VALUES, BUS_REQUEST_VALUES, BUS_SIGNAL_TRACE, BusChannelKey (+27 more)

### Community 27 - "Community 27"
Cohesion: 0.06
Nodes (35): allowScripts, esbuild@0.27.7, ffmpeg-static, file:../../plugins, file:../ziplayer, @ziplayer/plugin, dependencies, @discordjs/voice@^0.19.2 (+27 more)

### Community 28 - "Community 28"
Cohesion: 0.10
Nodes (20): youtubei.js@^18.3.0, createOutputStream(), createSabrStream(), createSabrVideoStream(), encryptRequest(), getClientInfo(), getExtensionFromMimeType(), getOnesiePlayerResponse() (+12 more)

### Community 29 - "Community 29"
Cohesion: 0.13
Nodes (21): b64(), deriveKeys(), HandshakeError, HandshakeInitiator, HandshakeResponder, HandshakeResult, Hs1, Hs2 (+13 more)

### Community 30 - "Community 30"
Cohesion: 0.07
Nodes (30): allowScripts, ffmpeg-static, author, bugs, url, dependencies, ziplayer@^0.2.6, description (+22 more)

### Community 31 - "Community 31"
Cohesion: 0.07
Nodes (13): BassEnergyOptions, DecodedOpusFrame, DecodedPcmFrame, FrequencyBandOptions, OpusDecoderAdapter, WebAudioAnalyserOptions, WebAudioClient, WebAudioClientEventMap (+5 more)

### Community 32 - "Community 32"
Cohesion: 0.18
Nodes (3): isValidHttpUrl(), richPresenceExt, sanitizeString()

### Community 33 - "Community 33"
Cohesion: 0.15
Nodes (22): LifecycleState, SaveState, TRACK_LOADER_RPC, TrackLoaderSlot, DebugLogger, AntiStuckControllerOptions, ConnectionControllerOptions, LifecycleControllerOptions (+14 more)

### Community 34 - "Community 34"
Cohesion: 0.10
Nodes (3): PlayerData, PlayerDataNamespaceMap, PlayerDataRegistry

### Community 35 - "Community 35"
Cohesion: 0.09
Nodes (13): createWorkletSource(), decodeOpusFrame(), getBassEnergy(), getFrequencyBands(), MAX_PENDING_OPUS_FRAMES, parseAudioConfig(), WEB_AUDIO_CHANNELS, WEB_AUDIO_FRAME_HEADER_BYTES (+5 more)

### Community 36 - "Community 36"
Cohesion: 0.11
Nodes (15): LavalinkEventMessage, LavalinkExtOptions, LavalinkLoadResponse, LavalinkLoadType, LavalinkNodeOptions, LavalinkPlayerInfo, LavalinkPlayerUpdateMessage, LavalinkPlaylistData (+7 more)

### Community 37 - "Community 37"
Cohesion: 0.18
Nodes (3): NodeManager, WebSocketHandler, InternalNode

### Community 43 - "Community 43"
Cohesion: 0.08
Nodes (23): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+15 more)

### Community 45 - "Community 45"
Cohesion: 0.20
Nodes (3): SearchControllerOptions, TTSState, ExtensionManager

### Community 46 - "Community 46"
Cohesion: 0.14
Nodes (19): BAD_KEYWORDS, dedupeTracks(), disposeLateStream(), ExtractedMediaId, extractMediaId(), Flight, getContentQualityScore(), levenshtein() (+11 more)

### Community 47 - "Community 47"
Cohesion: 0.16
Nodes (18): DPQueryResolver, DPQueryType, extractorsFromContainer(), hasZiPlayerPluginShape(), isConstructor(), isDistubePlugin(), isDistubePluginClass(), isDPExtractor() (+10 more)

### Community 48 - "Community 48"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+14 more)

### Community 49 - "Community 49"
Cohesion: 0.11
Nodes (10): music-metadata@^11.12.3, AttachmentsPluginOptions, { getTracks, getPreview }, spotifyPreview, spotifyTrack, TTSConfig, TTSPluginOptions, createPluginDebugLogger() (+2 more)

### Community 50 - "Community 50"
Cohesion: 0.17
Nodes (3): PlaybackSessionController, PlaybackStartController, PlaybackStartControllerOptions

### Community 53 - "Community 53"
Cohesion: 0.14
Nodes (8): LyricsLine, LyricsOptions, LyricsPlayerBinding, LyricsResult, LyricsSchedule, DiscordRpcUser, OPCODES, RichPresenceOptions

### Community 54 - "Community 54"
Cohesion: 0.09
Nodes (21): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+13 more)

### Community 55 - "Community 55"
Cohesion: 0.09
Nodes (21): 📚 Advanced Developer Guide, 🎛️ Audio Filters, Built-in Filters, 💬 Community & Support, ⚙️ Configuration Reference, 🎵 Core Usage & Controls, 📡 Events Reference, 📦 Installation (+13 more)

### Community 56 - "Community 56"
Cohesion: 0.10
Nodes (15): OpusDecoderAdapter, dependencies, opus-decoder@^0.7.12, description, engines, node, exports, files (+7 more)

### Community 57 - "Community 57"
Cohesion: 0.16
Nodes (3): Player-scoped extensions and Bus events, BaseExtension, ExtensionContext

### Community 59 - "Community 59"
Cohesion: 0.14
Nodes (9): HandshakeContext, fingerprint(), GeneratedIdentity, generateIdentity(), loadIdentity(), loadOrCreateIdentity(), NetRole, parsePublicKey() (+1 more)

### Community 60 - "Community 60"
Cohesion: 0.16
Nodes (3): PluginController, abortFlights(), createPluginRuntime()

### Community 61 - "Community 61"
Cohesion: 0.14
Nodes (7): DiscordPlayerExtractor, DiscordPlayerExtractorAdapter, dpResolve(), dpTrackToZiTrack(), getDPQueryResolver(), getDPQueryType(), mapToSearchType()

### Community 62 - "Community 62"
Cohesion: 0.10
Nodes (19): Adding a new plugin, CI & reviews, Code of Conduct, Commit style & branches, Contributing to ZiPlayer, Design principles, Development setup, Documentation (+11 more)

### Community 65 - "Community 65"
Cohesion: 0.10
Nodes (19): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+11 more)

### Community 66 - "Community 66"
Cohesion: 0.20
Nodes (8): aead(), nonce(), ReplayWindow, SecureChannel, SecureChannelOptions, SessionError, unaead(), RequestContext

### Community 67 - "Community 67"
Cohesion: 0.12
Nodes (5): PluginRuntime, StreamCacheEntry, RelatedTracksOptions, SourcePlugin, StreamInfo

### Community 68 - "Community 68"
Cohesion: 0.11
Nodes (17): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module (+9 more)

### Community 69 - "Community 69"
Cohesion: 0.11
Nodes (16): Repository structure, User-facing behavior, Validation, ZiPlayer repository guide for coding agents, 1. Install Graphify, 2. Build / Rebuild the Graph, 3. Query & Inspect, Build Core & Main Workspace Packages (+8 more)

### Community 70 - "Community 70"
Cohesion: 0.24
Nodes (13): assertSafeMediaUrl(), BLOCKED_HOSTS, inV4Cidr(), ipv4ToInt(), isBlockedIpAddress(), isBlockedIPv4(), isBlockedIPv6(), openSafeHttpStream() (+5 more)

### Community 72 - "Community 72"
Cohesion: 0.17
Nodes (3): SessionState, PlaybackSession, AntiStuckRetryContext

### Community 74 - "Community 74"
Cohesion: 0.18
Nodes (7): Key Architecture Guarantees:, 🧩 Advanced: Web Playback & Multi-Node (`@ziplayer/net`), Connection ownership (reference), Minimal browser client (Vite), Shared Discord and browser playback with server-side volume, Web playback (browser listeners), WebAudioConnection

### Community 75 - "Community 75"
Cohesion: 0.15
Nodes (5): PlaybackSkipController, PlaybackTrackEndController, PlaybackOrchestratorState, PlaybackSkipControllerOptions, PlaybackTrackEndControllerOptions

### Community 77 - "Community 77"
Cohesion: 0.14
Nodes (10): Adapter Classes (advanced), API, How detection works, Installation, `provide(plugin, options?)`, Quick Start, Writing a custom adapter, @ziplayer/adapters (+2 more)

### Community 79 - "Community 79"
Cohesion: 0.13
Nodes (14): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, lib, module, outDir, rootDir (+6 more)

### Community 81 - "Community 81"
Cohesion: 0.14
Nodes (14): libsodium-wrappers, @snazzah/davey, dependencies, @discordjs/voice@^0.19.2, ffmpeg-static@^5.3.0, libsodium-wrappers@^0.8.4, lru-cache@^11.5.2, opusscript@^0.1.1 (+6 more)

### Community 82 - "Community 82"
Cohesion: 0.15
Nodes (3): evictOldest(), TtlCache, TtlCacheEntry

### Community 83 - "Community 83"
Cohesion: 0.21
Nodes (4): buildGenericTrack(), DistubePlugin, DistubePluginAdapter, fetchHttpResponse()

### Community 84 - "Community 84"
Cohesion: 0.15
Nodes (12): Audio Spectrum and Audio React (Visualizers), Configuring `analyserOptions`, Control messages, Desktop Audio Support (Electron and Tauri), Electron Integration, Events, In-Browser Opus Decoding, Install and use (+4 more)

### Community 85 - "Community 85"
Cohesion: 0.15
Nodes (12): 3. Component Architecture, Current Features, Discord Rich Presence Extension, Installation, Lavalink Process Extension, License, Options (SpeechOptions), Quick Start (+4 more)

### Community 86 - "Community 86"
Cohesion: 0.15
Nodes (7): axios, OnVoiceChangeHook, PcmStream, prism, SpeechOptions, { Transform }, VoicePlayerBinding

### Community 87 - "Community 87"
Cohesion: 0.15
Nodes (12): AttachmentsPlugin, Included Plugins, Installation, License, Quick Start, Requirements, SoundCloudPlugin, SpotifyPlugin (+4 more)

### Community 88 - "Community 88"
Cohesion: 0.15
Nodes (10): Advanced Features: Internal Architecture, Architecture and Ownership, Bus Primitives, Controller Ownership, Forward Mode, Hard Invariants, Multi-Node Support (`@ziplayer/net`), Playback and Recovery Flow (+2 more)

### Community 89 - "Community 89"
Cohesion: 0.15
Nodes (12): bugs, url, description, engines, node, files, homepage, keywords (+4 more)

### Community 93 - "Community 93"
Cohesion: 0.30
Nodes (4): getEncoded(), isUrl(), TrackResolver, LavalinkRawTrack

### Community 97 - "Community 97"
Cohesion: 0.38
Nodes (10): CachedMinter, clearCachedMinter(), createMinter(), getCachedMinter(), getYouTubeWebPoMinter(), mintYouTubePoToken(), mintYouTubePoTokenBytes(), resetYouTubeBotGuard() (+2 more)

### Community 98 - "Community 98"
Cohesion: 0.20
Nodes (9): esbuild, tsup, devDependencies, esbuild@^0.28.2, tsup@^8.5.1, @types/node@^20.0.0, typescript@^5.0.0, @types/node (+1 more)

### Community 105 - "Community 105"
Cohesion: 0.32
Nodes (3): debug(), DiscordPlayerContainerAdapter, instantiatePlugin()

### Community 108 - "Community 108"
Cohesion: 0.38
Nodes (7): isHlsManifestUrl(), isNodeReadable(), resolveFfmpegBinary(), resolveStreamPayload(), spawnFfmpegInput(), toReadable(), urlToReadable()

### Community 116 - "Community 116"
Cohesion: 0.40
Nodes (5): scripts, build, dev, prepare, test:sabr-recreate

### Community 117 - "Community 117"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 120 - "Community 120"
Cohesion: 0.50
Nodes (3): Audio playback architecture, Current design, Validation

### Community 122 - "Community 122"
Cohesion: 0.50
Nodes (3): Reporting a Vulnerability, Security Policy, Supported Versions

### Community 123 - "Community 123"
Cohesion: 0.50
Nodes (4): allowScripts, esbuild@0.27.7, esbuild@0.28.2, ffmpeg-static

### Community 125 - "Community 125"
Cohesion: 0.67
Nodes (3): overrides, prism-media, opusscript

### Community 126 - "Community 126"
Cohesion: 0.67
Nodes (3): repository, type, url

## Knowledge Gaps
- **8 isolated node(s):** `RFC-6716`, `BACKGROUND`, `NORMAL`, `HIGH`, `CRITICAL` (+3 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 753 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **44 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `stream` connect `Community 3` to `Community 0`, `Community 33`, `Community 40`, `Community 10`, `Community 11`, `Community 15`, `Community 47`, `Community 49`, `Community 50`, `Community 86`, `Community 22`, `Community 26`, `Community 28`?**
  _High betweenness centrality (0.225) - this node is a cross-community bridge._
- **Are the 3 inferred relationships involving `Track` (e.g. with ``search(query: string, requestedBy: string): Promise<SearchResult>`` and `Search the cluster`) actually correct?**
  _`Track` has 3 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-6716`, `BACKGROUND`, `NORMAL` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.045324153757888695 - nodes in this community are weakly interconnected._
- **Why does `PlayerManager` connect `Community 12` to `Community 2`, `Community 3`, `Community 5`, `Community 8`, `Community 10`, `Community 11`, `Community 13`, `Community 18`, `Community 22`, `Community 33`, `Community 45`, `Community 46`, `Community 55`, `Community 57`, `Community 60`, `Community 67`, `Community 69`, `Community 82`, `Community 85`, `Community 87`, `Community 88`, `Community 92`?**
  _High betweenness centrality (0.117) - this node is a cross-community bridge._
- **Are the 9 inferred relationships involving `Player` (e.g. with `User-facing behavior` and `Player-scoped extensions and Bus events`) actually correct?**
  _`Player` has 9 INFERRED edges - model-reasoned connections that need verification._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.06971153846153846 - nodes in this community are weakly interconnected._