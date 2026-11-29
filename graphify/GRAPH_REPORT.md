# Graph Report - ZiPlayer  (2026-11-30)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 3113 nodes · 8057 edges · 132 communities (91 shown, 41 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 640 edges (avg confidence: 0.87)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `3b40896a`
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
- Community 88
- Community 89
- Community 90
- Community 91
- Community 92
- Community 93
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
- Community 107
- Community 108
- Community 109
- Community 110
- Community 111
- Community 112
- Community 113
- Community 114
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
- Community 128
- Community 129
- Community 130
- Community 131

## God Nodes (most connected - your core abstractions)
1. `Track` - 229 edges
2. `Player` - 179 edges
3. `Bus` - 143 edges
4. `PlayerManager` - 99 edges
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
- `Writing Your Own Plugin` --references--> `BasePlugin`  [INFERRED]
  ytbexecplug/README.md → ziplayer/src/plugins/BasePlugin.ts
- `Manager payload contract` --references--> `Player`  [INFERRED]
  docs/PLAYER_EVENT_FLOW.md → ziplayer/src/structures/Player.ts

## Import Cycles
- 2-file cycle: `ziplayer/src/structures/Bus.ts -> ziplayer/src/types/bus.ts -> ziplayer/src/structures/Bus.ts`
- 2-file cycle: `ziplayer/src/types/bus.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/bus.ts`
- 2-file cycle: `ziplayer/src/types/controller.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/controller.ts`
- 2-file cycle: `ziplayer/src/types/extension.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/extension.ts`
- 3-file cycle: `ziplayer/src/structures/Player.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/ziplayer.ts -> ziplayer/src/structures/Player.ts`
- 5-file cycle: `ziplayer/src/structures/Bus.ts -> ziplayer/src/types/bus.ts -> ziplayer/src/types/index.ts -> ziplayer/src/types/ziplayer.ts -> ziplayer/src/structures/Player.ts -> ziplayer/src/structures/Bus.ts`

## Communities (132 total, 41 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.05
Nodes (61): ConnectionSlot, DEBUG_PRIORITY, BusDispatchOptions, BusHandleContext, createPlayerSessionId(), DEFAULT_BUS_ACK_TIMEOUT_MS, DistributiveOmit, OUTPUT_TO_REQUEST_TYPE (+53 more)

### Community 1 - "Community 1"
Cohesion: 0.06
Nodes (3): Highlights, Player, ProgressBarOptions

### Community 2 - "Community 2"
Cohesion: 0.06
Nodes (18): Create a node and pin peers, Debugging what goes over MQTT, Detailed guide, How the nodes work together, Install and configure MQTT, Lifecycle and errors, Notes and limits, Provide search and streams (+10 more)

### Community 3 - "Community 3"
Cohesion: 0.12
Nodes (31): ALLOWED, ForwardState, NO_TRANSITION, PreloadState, ResourceRefreshController, ResourceRefreshState, StreamState, ActiveResourceState (+23 more)

### Community 4 - "Community 4"
Cohesion: 0.05
Nodes (42): API, Basic setup, `canHandle(query: string): boolean`, `extractPlaylist(url: string, requestedBy: string): Promise<Track[]>`, `getFallback(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, `getStream(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, How It Works, Installation (+34 more)

### Community 6 - "Community 6"
Cohesion: 0.08
Nodes (14): BusLatencyTrace, nowMs(), PlayerEventBridge, PlayerEventBridgeSlot, PlayerEventDebug, describeEvent(), fingerprintEvent(), sequenceByEvent (+6 more)

### Community 7 - "Community 7"
Cohesion: 0.05
Nodes (51): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.19.0, bgutils-js@^4.0.3 (+43 more)

### Community 8 - "Community 8"
Cohesion: 0.07
Nodes (5): LifecycleController, QueueController, TransitionController, VolumeController, createSharedControllers()

### Community 9 - "Community 9"
Cohesion: 0.07
Nodes (29): createOutputStream(), createSabrStream(), createSabrVideoStream(), encryptRequest(), getClientInfo(), getExtensionFromMimeType(), getOnesiePlayerResponse(), getYouTubeTVClientConfig() (+21 more)

### Community 11 - "Community 11"
Cohesion: 0.05
Nodes (46): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.13.5, @google/generative-ai@^0.24.1 (+38 more)

### Community 12 - "Community 12"
Cohesion: 0.09
Nodes (6): FilterEngine, isSafeCustomFilter(), SaveController, AudioFilter, PREDEFINED_FILTERS, SaveOptions

### Community 14 - "Community 14"
Cohesion: 0.11
Nodes (16): BilibiliPlugin, BilibiliPluginOptions, buvidFp(), cleanTitle(), durationToMS(), ENTITIES, EXCLIMBWUZHI_TEMPLATE, fixUrl() (+8 more)

### Community 15 - "Community 15"
Cohesion: 0.05
Nodes (41): allowScripts, ffmpeg-static, author, bugs, url, description, devDependencies, @types/node@^20.0.0 (+33 more)

### Community 16 - "Community 16"
Cohesion: 0.11
Nodes (17): PlaybackSkipController, PlaybackTrackEndController, PlayerQueue, QueueInsertRequest, reportStreamError(), createPlaybackOrchestrator(), PlaybackOrchestratorState, createIdleSnapshot() (+9 more)

### Community 17 - "Community 17"
Cohesion: 0.06
Nodes (40): bugs, url, description, devDependencies, aedes@^0.51.3, @discordjs/voice@^0.19.2, mqtt@^5.16.1, @types/node@^20.0.0 (+32 more)

### Community 18 - "Community 18"
Cohesion: 0.11
Nodes (28): Search the cluster, PROTOCOL_VERSION, planRoute(), PlanRouteInput, RoutePeer, RoutePlan, RouteTrack, dedupeNetTracks() (+20 more)

### Community 19 - "Community 19"
Cohesion: 0.10
Nodes (10): TracedTransport, MemoryBroker, MemoryTransport, Subscription, MqttTransport, MqttTransportOptions, MessageHandler, PublishOptions (+2 more)

### Community 20 - "Community 20"
Cohesion: 0.09
Nodes (29): stream, FilterController, LifecycleState, SaveState, VolumeState, TrackLoaderSlot, FilterControllerResourcePort, DebugLogger (+21 more)

### Community 21 - "Community 21"
Cohesion: 0.12
Nodes (11): Discord Rich Presence Extension, Installation, License, Options (SpeechOptions), Quick Start, Requirements & Tips, Roadmap (future ideas), @ziplayer/extension (+3 more)

### Community 22 - "Community 22"
Cohesion: 0.05
Nodes (35): ⚙️ Advanced Configuration, 🧠 Advanced Features, 🎛️ Audio Filters, Autoplay, Available filters, Batch Operations, ⚠️ Best Practices, Change a player ID (+27 more)

### Community 23 - "Community 23"
Cohesion: 0.06
Nodes (31): youtube-dl-exec, author, bugs, url, dependencies, youtube-dl-exec@^3.1.1, ziplayer@^0.3.11, description (+23 more)

### Community 24 - "Community 24"
Cohesion: 0.11
Nodes (31): RFC-6716, createOpusAudioResource(), CreateOpusAudioResourceOptions, demuxOggOpusToPackets(), demuxWebmOpusToPackets(), getOpusPacketDurationMs(), pipeWithOwnership(), validateOpusPacketDuration() (+23 more)

### Community 25 - "Community 25"
Cohesion: 0.10
Nodes (22): aead(), KIND, nonce(), ReplayWindow, SecureChannel, SecureChannelOptions, SessionError, unaead() (+14 more)

### Community 26 - "Community 26"
Cohesion: 0.06
Nodes (35): allowScripts, esbuild@0.27.7, ffmpeg-static, file:../../plugins, file:../ziplayer, @ziplayer/plugin, dependencies, @discordjs/voice@^0.19.2 (+27 more)

### Community 27 - "Community 27"
Cohesion: 0.06
Nodes (26): Common Mistakes to Avoid, Core Development Checks, Everyday Player API, Lifecycle and Configuration, Playback, Queue, Quick Start, Singleton Access (Recommended) (+18 more)

### Community 28 - "Community 28"
Cohesion: 0.12
Nodes (7): GlobalControllerEntry, globalControllerRegistry, GlobalControllerSlot, Bus, BusRequestError, createPlayerRequestId(), BusPoolRequest

### Community 30 - "Community 30"
Cohesion: 0.09
Nodes (30): ResolvedOptions, TTSState, BUS_OUTPUT_VALUES, BUS_REQUEST_VALUES, BUS_SIGNAL_TRACE, BusChannelKey, BusEventKey, BusOutputKey (+22 more)

### Community 32 - "Community 32"
Cohesion: 0.16
Nodes (5): NodeManager, WebSocketHandler, InternalNode, LavalinkExtOptions, LavalinkNodeOptions

### Community 33 - "Community 33"
Cohesion: 0.07
Nodes (30): allowScripts, ffmpeg-static, author, bugs, url, dependencies, ziplayer@^0.2.6, description (+22 more)

### Community 34 - "Community 34"
Cohesion: 0.07
Nodes (13): BassEnergyOptions, DecodedOpusFrame, DecodedPcmFrame, FrequencyBandOptions, OpusDecoderAdapter, WebAudioAnalyserOptions, WebAudioClient, WebAudioClientEventMap (+5 more)

### Community 35 - "Community 35"
Cohesion: 0.13
Nodes (3): abortFlights(), PluginManager, PluginManagerOptions

### Community 36 - "Community 36"
Cohesion: 0.13
Nodes (7): BasePlugin, abortError(), disposeLateStream(), joinFlight(), PluginRuntime, TrackResolveContext, VideoResolveOptions

### Community 39 - "Community 39"
Cohesion: 0.10
Nodes (3): PlayerData, PlayerDataNamespaceMap, PlayerDataRegistry

### Community 40 - "Community 40"
Cohesion: 0.09
Nodes (13): createWorkletSource(), decodeOpusFrame(), getBassEnergy(), getFrequencyBands(), MAX_PENDING_OPUS_FRAMES, parseAudioConfig(), WEB_AUDIO_CHANNELS, WEB_AUDIO_FRAME_HEADER_BYTES (+5 more)

### Community 41 - "Community 41"
Cohesion: 0.11
Nodes (14): LyricsLine, LyricsOptions, LyricsPlayerBinding, LyricsResult, LyricsSchedule, DiscordRpcUser, OPCODES, RichPresenceOptions (+6 more)

### Community 42 - "Community 42"
Cohesion: 0.17
Nodes (5): Hs1, Hs2, Hs3, NetNode, AudioFrame

### Community 43 - "Community 43"
Cohesion: 0.14
Nodes (19): lru-cache, SearchControllerOptions, ExtensionMetadata, invokableExtensionMethods, SearchRequest, ExtensionAfterPlayPayload, ExtensionMethod, ExtensionPlayRequest (+11 more)

### Community 46 - "Community 46"
Cohesion: 0.17
Nodes (17): b64(), deriveKeys(), HandshakeError, HandshakeInitiator, HandshakeResponder, HandshakeResult, hsNonce(), importRawPublic() (+9 more)

### Community 48 - "Community 48"
Cohesion: 0.15
Nodes (5): PlaybackSessionController, PlaybackStartController, OrchestratorCallbacks, PlayerMessageContext, PlaybackStartControllerOptions

### Community 49 - "Community 49"
Cohesion: 0.14
Nodes (5): PreloadController, newStreamSlot(), PreloadPlayerSlot, PlayerEventArgsMap, StreamSlot

### Community 50 - "Community 50"
Cohesion: 0.08
Nodes (6): assertVoiceChannel(), isRequester(), isSearchOptions(), normalizeTrackMetadata(), PlayOptions, SearchOptions

### Community 51 - "Community 51"
Cohesion: 0.16
Nodes (4): Shared Discord and browser playback, Unified Browser and Discord Audio Output (Shared Server Volume), Key Architecture Guarantees:, WebAudioConnection

### Community 53 - "Community 53"
Cohesion: 0.12
Nodes (12): HandshakeContext, fingerprint(), GeneratedIdentity, generateIdentity(), loadIdentity(), loadOrCreateIdentity(), NetRole, NodeIdentity (+4 more)

### Community 54 - "Community 54"
Cohesion: 0.08
Nodes (23): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+15 more)

### Community 55 - "Community 55"
Cohesion: 0.08
Nodes (23): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+15 more)

### Community 57 - "Community 57"
Cohesion: 0.11
Nodes (3): TTSQueueItem, SourcePlugin, Track

### Community 58 - "Community 58"
Cohesion: 0.16
Nodes (18): DPQueryResolver, DPQueryType, extractorsFromContainer(), hasZiPlayerPluginShape(), isConstructor(), isDistubePlugin(), isDistubePluginClass(), isDPExtractor() (+10 more)

### Community 59 - "Community 59"
Cohesion: 0.13
Nodes (13): LavalinkEventMessage, LavalinkLoadResponse, LavalinkLoadType, LavalinkPlayerInfo, LavalinkPlayerUpdateMessage, LavalinkPlaylistData, LavalinkReadyMessage, LavalinkStats (+5 more)

### Community 60 - "Community 60"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+14 more)

### Community 61 - "Community 61"
Cohesion: 0.11
Nodes (10): music-metadata@^11.12.3, AttachmentsPluginOptions, { getTracks, getPreview }, spotifyPreview, spotifyTrack, TTSConfig, TTSPluginOptions, createPluginDebugLogger() (+2 more)

### Community 64 - "Community 64"
Cohesion: 0.09
Nodes (21): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+13 more)

### Community 65 - "Community 65"
Cohesion: 0.16
Nodes (10): AUDIO_FLAG_EOS, RemoteStream, DEFAULT_ALLOWED_STREAM_TYPES, fetchUrl(), OpenStream, ProvidedStreamInfo, StreamProvider, StreamProviderOptions (+2 more)

### Community 66 - "Community 66"
Cohesion: 0.09
Nodes (21): 📚 Advanced Developer Guide, 🎛️ Audio Filters, Built-in Filters, 💬 Community & Support, ⚙️ Configuration Reference, 🎵 Core Usage & Controls, 📡 Events Reference, 📦 Installation (+13 more)

### Community 67 - "Community 67"
Cohesion: 0.10
Nodes (15): OpusDecoderAdapter, dependencies, opus-decoder@^0.7.12, description, engines, node, exports, files (+7 more)

### Community 69 - "Community 69"
Cohesion: 0.17
Nodes (3): SessionState, PlaybackSession, AntiStuckRetryContext

### Community 71 - "Community 71"
Cohesion: 0.16
Nodes (16): BAD_KEYWORDS, createPluginRuntime(), dedupeTracks(), ExtractedMediaId, extractMediaId(), Flight, getContentQualityScore(), levenshtein() (+8 more)

### Community 73 - "Community 73"
Cohesion: 0.14
Nodes (7): DiscordPlayerExtractor, DiscordPlayerExtractorAdapter, dpResolve(), dpTrackToZiTrack(), getDPQueryResolver(), getDPQueryType(), mapToSearchType()

### Community 74 - "Community 74"
Cohesion: 0.10
Nodes (19): Adding a new plugin, CI & reviews, Code of Conduct, Commit style & branches, Contributing to ZiPlayer, Design principles, Development setup, Documentation (+11 more)

### Community 76 - "Community 76"
Cohesion: 0.10
Nodes (19): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+11 more)

### Community 78 - "Community 78"
Cohesion: 0.19
Nodes (4): Controller Ownership, PlaybackPlayController, selectPlaybackTracks(), PlaybackPreparationController

### Community 79 - "Community 79"
Cohesion: 0.21
Nodes (3): SearchController, SearchState, SearchResult

### Community 81 - "Community 81"
Cohesion: 0.11
Nodes (17): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module (+9 more)

### Community 82 - "Community 82"
Cohesion: 0.24
Nodes (13): assertSafeMediaUrl(), BLOCKED_HOSTS, inV4Cidr(), ipv4ToInt(), isBlockedIpAddress(), isBlockedIPv4(), isBlockedIPv6(), openSafeHttpStream() (+5 more)

### Community 83 - "Community 83"
Cohesion: 0.18
Nodes (12): AntiStuckController, AntiStuckState, clearTimer(), delay(), getRetryCount(), recover(), reset(), trackKey() (+4 more)

### Community 84 - "Community 84"
Cohesion: 0.14
Nodes (10): Adapter Classes (advanced), API, How detection works, Installation, `provide(plugin, options?)`, Quick Start, Writing a custom adapter, @ziplayer/adapters (+2 more)

### Community 86 - "Community 86"
Cohesion: 0.13
Nodes (14): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, lib, module, outDir, rootDir (+6 more)

### Community 87 - "Community 87"
Cohesion: 0.14
Nodes (14): libsodium-wrappers, @snazzah/davey, dependencies, @discordjs/voice@^0.19.2, ffmpeg-static@^5.3.0, libsodium-wrappers@^0.8.4, lru-cache@^11.5.2, opusscript@^0.1.1 (+6 more)

### Community 88 - "Community 88"
Cohesion: 0.21
Nodes (4): buildGenericTrack(), DistubePlugin, DistubePluginAdapter, fetchHttpResponse()

### Community 89 - "Community 89"
Cohesion: 0.15
Nodes (12): Audio Spectrum and Audio React (Visualizers), Configuring `analyserOptions`, Control messages, Desktop Audio Support (Electron and Tauri), Electron Integration, Events, In-Browser Opus Decoding, Install and use (+4 more)

### Community 90 - "Community 90"
Cohesion: 0.15
Nodes (12): AttachmentsPlugin, Included Plugins, Installation, License, Quick Start, Requirements, SoundCloudPlugin, SpotifyPlugin (+4 more)

### Community 91 - "Community 91"
Cohesion: 0.15
Nodes (12): AttachmentsPlugin, Included Plugins, Installation, License, Quick Start, Requirements, SoundCloudPlugin, SpotifyPlugin (+4 more)

### Community 92 - "Community 92"
Cohesion: 0.15
Nodes (12): bugs, url, description, engines, node, files, homepage, keywords (+4 more)

### Community 96 - "Community 96"
Cohesion: 0.30
Nodes (4): getEncoded(), isUrl(), TrackResolver, LavalinkRawTrack

### Community 98 - "Community 98"
Cohesion: 0.17
Nodes (9): Advanced Features: Internal Architecture, Architecture and Ownership, Bus Primitives, Forward Mode, Hard Invariants, Multi-Node Support (`@ziplayer/net`), Playback and Recovery Flow, Teardown Order (+1 more)

### Community 100 - "Community 100"
Cohesion: 0.23
Nodes (3): TrackResolver, SharedControllerSet, TrackResolverOptions

### Community 101 - "Community 101"
Cohesion: 0.20
Nodes (9): esbuild, tsup, devDependencies, esbuild@^0.28.2, tsup@^8.5.1, @types/node@^20.0.0, typescript@^5.0.0, @types/node (+1 more)

### Community 102 - "Community 102"
Cohesion: 0.22
Nodes (3): evictOldest(), TtlCache, TtlCacheEntry

### Community 105 - "Community 105"
Cohesion: 0.32
Nodes (3): debug(), DiscordPlayerContainerAdapter, instantiatePlugin()

### Community 106 - "Community 106"
Cohesion: 0.25
Nodes (5): 3. Component Architecture, Current Features, Lavalink Process Extension, Player-scoped extensions and Bus events, voiceExt (Speech‑to‑Text)

### Community 109 - "Community 109"
Cohesion: 0.38
Nodes (7): isHlsManifestUrl(), isNodeReadable(), resolveFfmpegBinary(), resolveStreamPayload(), spawnFfmpegInput(), toReadable(), urlToReadable()

### Community 112 - "Community 112"
Cohesion: 0.29
Nodes (6): Event mapping, Legacy parity notes, Manager payload contract, Player Event Flow, Purpose, Rules

### Community 117 - "Community 117"
Cohesion: 0.33
Nodes (6): 🧩 Advanced: Web Playback & Multi-Node (`@ziplayer/net`), Connection ownership (reference), Minimal browser client (Vite), Multi-node clustering with `@ziplayer/net`, Shared Discord and browser playback with server-side volume, Web playback (browser listeners)

### Community 119 - "Community 119"
Cohesion: 0.40
Nodes (5): scripts, build, dev, prepare, test:sabr-recreate

### Community 120 - "Community 120"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 122 - "Community 122"
Cohesion: 0.50
Nodes (4): Repository structure, User-facing behavior, Validation, ZiPlayer repository guide for coding agents

### Community 124 - "Community 124"
Cohesion: 0.50
Nodes (3): Expected diagnostic sequence, Player Event Debugging, What to verify

### Community 125 - "Community 125"
Cohesion: 0.50
Nodes (3): Audio playback architecture, Current design, Validation

### Community 126 - "Community 126"
Cohesion: 0.50
Nodes (3): Reporting a Vulnerability, Security Policy, Supported Versions

### Community 127 - "Community 127"
Cohesion: 0.50
Nodes (4): allowScripts, esbuild@0.27.7, esbuild@0.28.2, ffmpeg-static

### Community 129 - "Community 129"
Cohesion: 0.67
Nodes (3): overrides, prism-media, opusscript

### Community 130 - "Community 130"
Cohesion: 0.67
Nodes (3): repository, type, url

## Knowledge Gaps
- **8 isolated node(s):** `RFC-6716`, `BACKGROUND`, `NORMAL`, `HIGH`, `CRITICAL` (+3 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 826 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **41 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `stream` connect `Community 20` to `Community 0`, `Community 3`, `Community 41`, `Community 9`, `Community 11`, `Community 48`, `Community 49`, `Community 29`, `Community 16`, `Community 23`, `Community 58`, `Community 27`, `Community 61`, `Community 30`?**
  _High betweenness centrality (0.225) - this node is a cross-community bridge._
- **Are the 3 inferred relationships involving `Track` (e.g. with ``search(query: string, requestedBy: string): Promise<SearchResult>`` and `Search the cluster`) actually correct?**
  _`Track` has 3 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-6716`, `BACKGROUND`, `NORMAL` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.05242566510172144 - nodes in this community are weakly interconnected._
- **Why does `PlayerManager` connect `Community 5` to `Community 0`, `Community 1`, `Community 2`, `Community 3`, `Community 6`, `Community 20`, `Community 21`, `Community 22`, `Community 24`, `Community 27`, `Community 28`, `Community 35`, `Community 43`, `Community 44`, `Community 57`, `Community 66`, `Community 70`, `Community 71`, `Community 80`, `Community 90`, `Community 91`, `Community 98`, `Community 99`, `Community 100`, `Community 106`, `Community 112`, `Community 117`, `Community 121`, `Community 122`?**
  _High betweenness centrality (0.119) - this node is a cross-community bridge._
- **Are the 14 inferred relationships involving `Player` (e.g. with `User-facing behavior` and `Manager payload contract`) actually correct?**
  _`Player` has 14 INFERRED edges - model-reasoned connections that need verification._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.057342657342657345 - nodes in this community are weakly interconnected._