# Graph Report - ZiPlayer  (2026-12-28)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 2653 nodes · 6164 edges · 119 communities (89 shown, 30 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 497 edges (avg confidence: 0.88)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `6484a172`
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
- Community 88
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
- Community 107
- Community 108
- Community 109
- Community 110
- Community 111
- Community 112
- Community 113
- Community 114
- Community 116
- Community 117
- Community 118

## God Nodes (most connected - your core abstractions)
1. `Player` - 123 edges
2. `Track` - 106 edges
3. `Bus` - 93 edges
4. `PlayerManager` - 56 edges
5. `BusOwner` - 50 edges
6. `StreamInfo` - 49 edges
7. `NetNode` - 47 edges
8. `LegacyPlayerQueue` - 47 edges
9. `PluginManager` - 46 edges
10. `ExtensionManager` - 44 edges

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

## Communities (119 total, 30 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.07
Nodes (36): Bus, fmtPlayer(), HandlerEntry, LaneState, lastDefined(), ListenerEntry, now(), raceAbort() (+28 more)

### Community 1 - "Community 1"
Cohesion: 0.07
Nodes (16): Create a node and pin peers, Debugging what goes over MQTT, Detailed guide, How the nodes work together, Install and configure MQTT, Lifecycle and errors, Notes and limits, Provide search and streams (+8 more)

### Community 2 - "Community 2"
Cohesion: 0.06
Nodes (24): Audio Spectrum and Audio React (Visualizers), Configuring `analyserOptions`, Control messages, Desktop Audio Support (Electron and Tauri), Electron Integration, Events, In-Browser Opus Decoding, Install and use (+16 more)

### Community 4 - "Community 4"
Cohesion: 0.06
Nodes (40): API, Basic setup, `canHandle(query: string): boolean`, `extractPlaylist(url: string, requestedBy: string): Promise<Track[]>`, `getFallback(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, `getStream(track: Track, signal?: AbortSignal): Promise<StreamInfo>`, How It Works, Installation (+32 more)

### Community 5 - "Community 5"
Cohesion: 0.09
Nodes (32): Search the cluster, TrustedPeer, NetExtension, NetNodeOptions, planRoute(), PlanRouteInput, RoutePeer, RoutePlan (+24 more)

### Community 6 - "Community 6"
Cohesion: 0.05
Nodes (47): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.13.5, @google/generative-ai@^0.24.1 (+39 more)

### Community 7 - "Community 7"
Cohesion: 0.10
Nodes (5): AudioController, FadeController, getBufferedMs(), sleep(), TTSController

### Community 8 - "Community 8"
Cohesion: 0.10
Nodes (13): AudioSlot, RegisteredPlugin, PreloadEntry, BasePlugin, PluginRuntime, RelatedTracksOptions, SourcePlugin, SourcePluginCtor (+5 more)

### Community 9 - "Community 9"
Cohesion: 0.11
Nodes (16): BilibiliPlugin, BilibiliPluginOptions, buvidFp(), cleanTitle(), durationToMS(), ENTITIES, EXCLIMBWUZHI_TEMPLATE, fixUrl() (+8 more)

### Community 10 - "Community 10"
Cohesion: 0.09
Nodes (16): assertSafeMediaUrl(), BLOCKED_HOSTS, inV4Cidr(), ipv4ToInt(), isBlockedIpAddress(), isBlockedIPv4(), isBlockedIPv6(), openSafeHttpStream() (+8 more)

### Community 12 - "Community 12"
Cohesion: 0.05
Nodes (41): allowScripts, ffmpeg-static, author, bugs, url, description, devDependencies, @types/node@^20.0.0 (+33 more)

### Community 13 - "Community 13"
Cohesion: 0.06
Nodes (40): bugs, url, description, devDependencies, aedes@^0.51.3, @discordjs/voice@^0.19.2, mqtt@^5.16.1, @types/node@^20.0.0 (+32 more)

### Community 14 - "Community 14"
Cohesion: 0.07
Nodes (10): Controller Ownership (`src/controllers/`), FlowController, createControllers(), PreloadController, RecoveryController, ResolveController, attachDestroyHook(), SaveController (+2 more)

### Community 15 - "Community 15"
Cohesion: 0.15
Nodes (26): code(), emit(), exec(), flow(), validateFlow(), connConnectFlow, filterApplyFlow, signature() (+18 more)

### Community 16 - "Community 16"
Cohesion: 0.09
Nodes (31): RFC-6716, createOpusAudioResource(), CreateOpusAudioResourceOptions, demuxOggOpusToPackets(), demuxWebmOpusToPackets(), getOpusPacketDurationMs(), pipeWithOwnership(), validateOpusPacketDuration() (+23 more)

### Community 17 - "Community 17"
Cohesion: 0.18
Nodes (10): resolveFfmpegExecutable(), BusOwner, ExecContext, ForwardEntry, PresenceSlot, QueueEntry, RecoverySlot, TTSSlot (+2 more)

### Community 18 - "Community 18"
Cohesion: 0.10
Nodes (10): TracedTransport, MemoryBroker, MemoryTransport, Subscription, MqttTransport, MqttTransportOptions, MessageHandler, PublishOptions (+2 more)

### Community 21 - "Community 21"
Cohesion: 0.06
Nodes (35): allowScripts, esbuild@0.27.7, ffmpeg-static, file:../../plugins, file:../ziplayer, @ziplayer/plugin, dependencies, @discordjs/voice@^0.19.2 (+27 more)

### Community 22 - "Community 22"
Cohesion: 0.07
Nodes (35): allowScripts, ffmpeg-static, author, bugs, url, dependencies, axios@^1.19.0, bgutils-js@^4.0.3 (+27 more)

### Community 23 - "Community 23"
Cohesion: 0.10
Nodes (10): clamp16(), CrossfadeCurve, CrossfadeOptions, PcmCrossfadeMixer, PcmMixerOptions, PlaySlotOptions, Ramp, Slot (+2 more)

### Community 24 - "Community 24"
Cohesion: 0.14
Nodes (5): Discord Rich Presence Extension, Options (SpeechOptions), isValidHttpUrl(), richPresenceExt, sanitizeString()

### Community 25 - "Community 25"
Cohesion: 0.09
Nodes (20): youtubei.js@^18.3.0, createOutputStream(), createSabrStream(), createSabrVideoStream(), encryptRequest(), getClientInfo(), getExtensionFromMimeType(), getOnesiePlayerResponse() (+12 more)

### Community 26 - "Community 26"
Cohesion: 0.11
Nodes (20): Lifecycle and Configuration, ControllerSet, PlayerHandle, attachEventBridge(), EventBridgeHost, assertVoiceChannel(), isRequester(), normalizeTrackMetadata() (+12 more)

### Community 27 - "Community 27"
Cohesion: 0.12
Nodes (8): ALLOWED_FILTERS, ApplyOptions, FilterAction, FilterRunner, PlayerFilter, resolveFilterInput(), AudioFilter, PREDEFINED_FILTERS

### Community 29 - "Community 29"
Cohesion: 0.08
Nodes (16): Singleton Access (Recommended), 🚀 Basic Usage, 💬 Community & Support, 📡 Events Reference, 📦 Installation, 📄 License, Manual Player Setup & Controls, One-Line Play with `manager.play()` (+8 more)

### Community 30 - "Community 30"
Cohesion: 0.07
Nodes (30): allowScripts, ffmpeg-static, author, bugs, url, dependencies, ziplayer@^0.2.6, description (+22 more)

### Community 31 - "Community 31"
Cohesion: 0.11
Nodes (19): PlayerEvent, PlayerEventType, ExtensionMetadata, invokableExtensionMethods, ManagedStream, StreamManagerOptions, ExtensionAfterPlayPayload, ExtensionContext (+11 more)

### Community 32 - "Community 32"
Cohesion: 0.07
Nodes (13): BassEnergyOptions, DecodedOpusFrame, DecodedPcmFrame, FrequencyBandOptions, OpusDecoderAdapter, WebAudioAnalyserOptions, WebAudioClient, WebAudioClientEventMap (+5 more)

### Community 33 - "Community 33"
Cohesion: 0.11
Nodes (13): LyricsLine, LyricsOptions, LyricsPlayerBinding, LyricsResult, LyricsSchedule, DiscordRpcUser, OPCODES, RichPresenceOptions (+5 more)

### Community 34 - "Community 34"
Cohesion: 0.17
Nodes (4): NodeManager, WebSocketHandler, InternalNode, LavalinkExtOptions

### Community 36 - "Community 36"
Cohesion: 0.13
Nodes (18): Option 1: Patch at `PlayerManager` creation, Option 2: Patch dynamically at runtime & revert, Patching Built-in Flows (`options.flows` & `manager.flows.patch`), asArray(), cloneFlow(), cloneNodes(), collectIds(), find() (+10 more)

### Community 37 - "Community 37"
Cohesion: 0.12
Nodes (20): KIND, formatNetDebug(), hexPreview(), NetDebugKind, NetDebugLayer, redact(), Pending, RequestHandler (+12 more)

### Community 38 - "Community 38"
Cohesion: 0.09
Nodes (14): createWorkletSource(), decodeOpusFrame(), getBassEnergy(), getFrequencyBands(), MAX_PENDING_OPUS_FRAMES, parseAudioConfig(), WEB_AUDIO_CHANNELS, WEB_AUDIO_FRAME_HEADER_BYTES (+6 more)

### Community 40 - "Community 40"
Cohesion: 0.16
Nodes (5): abortFlights(), createPluginRuntime(), PluginManager, PluginManagerOptions, SearchResult

### Community 41 - "Community 41"
Cohesion: 0.16
Nodes (18): b64(), deriveKeys(), HandshakeError, HandshakeInitiator, HandshakeResponder, HandshakeResult, hsNonce(), importRawPublic() (+10 more)

### Community 43 - "Community 43"
Cohesion: 0.18
Nodes (5): Hs1, Hs2, Hs3, NetDebugEvent, NetNode

### Community 44 - "Community 44"
Cohesion: 0.10
Nodes (12): music-metadata@^11.12.3, @zibot/scdl@^0.1.7, AttachmentsPluginOptions, { getTracks, getPreview }, spotifyPreview, spotifyTrack, TTSConfig, TTSPluginOptions (+4 more)

### Community 45 - "Community 45"
Cohesion: 0.09
Nodes (15): Multi-Node Support (`@ziplayer/net`), guardedStreams, guardStreamErrors(), inferStreamType(), normalizeStreamInfo(), PlaybackMirrorOptions, PlayerManagerStats, PlayerRuntimeState (+7 more)

### Community 46 - "Community 46"
Cohesion: 0.14
Nodes (4): ConnectionController, isWebAudioConnection(), ForwardController, ForwardHealthStatus

### Community 47 - "Community 47"
Cohesion: 0.13
Nodes (15): wait(), LavalinkEventMessage, LavalinkLoadResponse, LavalinkLoadType, LavalinkNodeOptions, LavalinkPlayerInfo, LavalinkPlayerUpdateMessage, LavalinkPlaylistData (+7 more)

### Community 48 - "Community 48"
Cohesion: 0.16
Nodes (18): DPQueryResolver, DPQueryType, extractorsFromContainer(), hasZiPlayerPluginShape(), isConstructor(), isDistubePlugin(), isDistubePluginClass(), isDPExtractor() (+10 more)

### Community 49 - "Community 49"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+14 more)

### Community 50 - "Community 50"
Cohesion: 0.09
Nodes (22): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames, lib (+14 more)

### Community 52 - "Community 52"
Cohesion: 0.17
Nodes (3): axios, PcmStream, voiceExt

### Community 53 - "Community 53"
Cohesion: 0.09
Nodes (21): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+13 more)

### Community 54 - "Community 54"
Cohesion: 0.16
Nodes (18): abortError(), BAD_KEYWORDS, dedupeTracks(), disposeLateStream(), ExtractedMediaId, extractMediaId(), Flight, getContentQualityScore() (+10 more)

### Community 55 - "Community 55"
Cohesion: 0.10
Nodes (15): OpusDecoderAdapter, dependencies, opus-decoder@^0.7.12, description, engines, node, exports, files (+7 more)

### Community 56 - "Community 56"
Cohesion: 0.14
Nodes (7): DiscordPlayerExtractor, DiscordPlayerExtractorAdapter, dpResolve(), dpTrackToZiTrack(), getDPQueryResolver(), getDPQueryType(), mapToSearchType()

### Community 57 - "Community 57"
Cohesion: 0.10
Nodes (19): Adding a new plugin, CI & reviews, Code of Conduct, Commit style & branches, Contributing to ZiPlayer, Design principles, Development setup, Documentation (+11 more)

### Community 58 - "Community 58"
Cohesion: 0.11
Nodes (11): 3. Component Architecture, Current Features, Installation, Lavalink Process Extension, License, Player-scoped extensions and Bus events, Quick Start, Requirements & Tips (+3 more)

### Community 59 - "Community 59"
Cohesion: 0.15
Nodes (10): HandshakeContext, fingerprint(), GeneratedIdentity, generateIdentity(), loadIdentity(), loadOrCreateIdentity(), NetRole, NodeIdentity (+2 more)

### Community 61 - "Community 61"
Cohesion: 0.10
Nodes (19): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames (+11 more)

### Community 62 - "Community 62"
Cohesion: 0.18
Nodes (5): ConnectionSlot, PlayOptions, Requester, SearchOptions, VoiceChannel

### Community 63 - "Community 63"
Cohesion: 0.11
Nodes (17): compilerOptions, allowSyntheticDefaultImports, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module (+9 more)

### Community 64 - "Community 64"
Cohesion: 0.11
Nodes (16): Repository structure, User-facing behavior, Validation, ZiPlayer repository guide for coding agents, 1. Install Graphify, 2. Build / Rebuild the Graph, 3. Query & Inspect, Build Core & Main Workspace Packages (+8 more)

### Community 65 - "Community 65"
Cohesion: 0.21
Nodes (8): aead(), nonce(), ReplayWindow, SecureChannel, SecureChannelOptions, SessionError, unaead(), RequestContext

### Community 66 - "Community 66"
Cohesion: 0.15
Nodes (7): isTrackObject(), PlayController, PlaySlot, PlaybackMode, FORWARD, NATIVE, REMOTE

### Community 67 - "Community 67"
Cohesion: 0.12
Nodes (6): 🧩 Advanced Usage: Bus, Patching & Custom Flows, Building & Running Custom Flows (`flow(...)`), Bus Handlers & Event Listeners, Default Flows Overview, Distributed Audio & Voice Relay (`@ziplayer/net`), SourceExtension

### Community 68 - "Community 68"
Cohesion: 0.21
Nodes (3): applyPatches(), FlowRegistry, stepList()

### Community 70 - "Community 70"
Cohesion: 0.22
Nodes (5): LaneSpec, BranchBuilder, FlowBuilder, NodeListBuilder, FlowState

### Community 71 - "Community 71"
Cohesion: 0.33
Nodes (15): abortable(), lastDefined(), message(), resolveTimeout(), runCode(), runEmit(), runExec(), runFlow() (+7 more)

### Community 72 - "Community 72"
Cohesion: 0.14
Nodes (10): Adapter Classes (advanced), API, How detection works, Installation, `provide(plugin, options?)`, Quick Start, Writing a custom adapter, @ziplayer/adapters (+2 more)

### Community 73 - "Community 73"
Cohesion: 0.13
Nodes (14): compilerOptions, declaration, esModuleInterop, forceConsistentCasingInFileNames, lib, module, outDir, rootDir (+6 more)

### Community 74 - "Community 74"
Cohesion: 0.13
Nodes (12): Advanced Features: Internal Architecture, Architecture and Ownership, Bus Primitives (`src/bus/` & `src/flows/`), Common Mistakes to Avoid, Core Development Checks, Forward Mode, Hard Invariants, Playback and Recovery Flow (+4 more)

### Community 75 - "Community 75"
Cohesion: 0.21
Nodes (4): buildGenericTrack(), DistubePlugin, DistubePluginAdapter, fetchHttpResponse()

### Community 76 - "Community 76"
Cohesion: 0.28
Nodes (4): getEncoded(), isUrl(), TrackResolver, LavalinkRawTrack

### Community 77 - "Community 77"
Cohesion: 0.15
Nodes (12): AttachmentsPlugin, Included Plugins, Installation, License, Quick Start, Requirements, SoundCloudPlugin, SpotifyPlugin (+4 more)

### Community 78 - "Community 78"
Cohesion: 0.15
Nodes (13): libsodium-wrappers, lru-cache, @snazzah/davey, dependencies, @discordjs/voice@^0.19.2, ffmpeg-static@^5.3.0, libsodium-wrappers@^0.8.4, lru-cache@^11.5.2 (+5 more)

### Community 79 - "Community 79"
Cohesion: 0.15
Nodes (12): bugs, url, description, engines, node, files, homepage, keywords (+4 more)

### Community 80 - "Community 80"
Cohesion: 0.23
Nodes (4): destroyLateStream(), instantiatePlugin(), matchesPluginFilter(), PluginController

### Community 84 - "Community 84"
Cohesion: 0.18
Nodes (5): trimWebmStreamToTime(), WEBM_CLUSTER_ID, WEBM_SEGMENT_ID, WEBM_UNKNOWN_SIZE_8, webStreamToNodeStream()

### Community 85 - "Community 85"
Cohesion: 0.30
Nodes (6): LOOP_MODES, MAX_HISTORY_SIZE, MAX_QUEUE_SIZE, parseLoopMode(), LoopMode, LoopModeInput

### Community 86 - "Community 86"
Cohesion: 0.18
Nodes (3): evictOldest(), TtlCache, TtlCacheEntry

### Community 87 - "Community 87"
Cohesion: 0.18
Nodes (10): `conn.connect`, `filter.apply`, `play.next`, `play.request`, `play.start`, `player.destroy`, `seek`, `stream.reposition` (+2 more)

### Community 88 - "Community 88"
Cohesion: 0.18
Nodes (11): devDependencies, tsup@^8.5.1, @types/jsdom@^27.0.0, @types/mime-types@^3.0.1, @types/node@^20.19.43, typescript@^5.9.3, tsup, @types/jsdom (+3 more)

### Community 89 - "Community 89"
Cohesion: 0.38
Nodes (10): CachedMinter, clearCachedMinter(), createMinter(), getCachedMinter(), getYouTubeWebPoMinter(), mintYouTubePoToken(), mintYouTubePoTokenBytes(), resetYouTubeBotGuard() (+2 more)

### Community 95 - "Community 95"
Cohesion: 0.22
Nodes (9): esbuild, devDependencies, esbuild@^0.28.2, tsup@^8.5.1, @types/node@^20.0.0, typescript@^5.0.0, tsup, @types/node (+1 more)

### Community 96 - "Community 96"
Cohesion: 0.22
Nodes (8): Everyday Player API, Playback, Queue, State and Events, Unified Browser and Discord Audio Output (Shared AudioResource and Volume), ✨ Key Features, ManagerEvents, PlayResult

### Community 98 - "Community 98"
Cohesion: 0.32
Nodes (3): debug(), DiscordPlayerContainerAdapter, instantiatePlugin()

### Community 99 - "Community 99"
Cohesion: 0.38
Nodes (7): isHlsManifestUrl(), isNodeReadable(), resolveFfmpegBinary(), resolveStreamPayload(), spawnFfmpegInput(), toReadable(), urlToReadable()

### Community 105 - "Community 105"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 106 - "Community 106"
Cohesion: 0.40
Nodes (5): scripts, build, build:fast, dev, prepare

### Community 107 - "Community 107"
Cohesion: 0.40
Nodes (3): ⚙️ Configuration Reference, `PlayerManagerOptions`, `PlayerOptions`

### Community 109 - "Community 109"
Cohesion: 0.50
Nodes (3): main(), plugin, track

### Community 110 - "Community 110"
Cohesion: 0.50
Nodes (3): Reporting a Vulnerability, Security Policy, Supported Versions

### Community 111 - "Community 111"
Cohesion: 0.50
Nodes (4): allowScripts, esbuild@0.27.7, esbuild@0.28.2, ffmpeg-static

### Community 114 - "Community 114"
Cohesion: 0.67
Nodes (3): repository, type, url

### Community 116 - "Community 116"
Cohesion: 0.67
Nodes (3): overrides, prism-media, opusscript

### Community 117 - "Community 117"
Cohesion: 0.67
Nodes (3): repository, type, url

## Knowledge Gaps
- **4 isolated node(s):** `RFC-6716`, `NATIVE`, `REMOTE`, `FORWARD`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 746 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **30 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `stream` connect `Community 6` to `Community 33`, `Community 44`, `Community 45`, `Community 48`, `Community 17`, `Community 84`, `Community 25`, `Community 31`?**
  _High betweenness centrality (0.127) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `Player` (e.g. with `User-facing behavior` and `Player-scoped extensions and Bus events`) actually correct?**
  _`Player` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-6716`, `NATIVE`, `REMOTE` to the rest of the system?**
  _4 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.06841046277665996 - nodes in this community are weakly interconnected._
- **Why does `Bus` connect `Community 0` to `Community 3`, `Community 7`, `Community 10`, `Community 11`, `Community 14`, `Community 15`, `Community 16`, `Community 17`, `Community 26`, `Community 27`, `Community 29`, `Community 31`, `Community 46`, `Community 66`, `Community 68`, `Community 71`, `Community 74`, `Community 80`, `Community 85`, `Community 87`, `Community 91`, `Community 96`, `Community 97`?**
  _High betweenness centrality (0.084) - this node is a cross-community bridge._
- **Are the 3 inferred relationships involving `Track` (e.g. with ``search(query: string, requestedBy: string): Promise<SearchResult>`` and `Search the cluster`) actually correct?**
  _`Track` has 3 INFERRED edges - model-reasoned connections that need verification._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.06721215663354763 - nodes in this community are weakly interconnected._