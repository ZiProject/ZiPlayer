import type { AudioPlayer } from "@discordjs/voice";
import type { VoiceConnection } from "@discordjs/voice";
import type { Bus } from "../structures/Bus";
import type { PlaybackSession } from "../structures/PlaybackSession";
import type { PreloadManager } from "../structures/PreloadManager";
import type { PlaybackSessionController } from "../controller/PlaybackSessionController";
import type { TrackLoader } from "../structures/TrackLoader";
import type { PluginManager } from "../plugins";
import type { ExtensionManager } from "../extensions";
import type { PlayerOptions, Track, TrackMiddleware, StreamInfo } from "./index";
import type { DebugLogger } from "./debug";
export interface PlaybackStartControllerOptions {
	bus: Bus;
	sessionController: PlaybackSessionController;
	transitionEnabled: () => boolean;
	stopPlayback: (signal: AbortSignal, cancelPreload?: boolean) => void | Promise<void>;
	prepareTrack: (session: PlaybackSession, context: import("./bus").PlayerMessageContext) => Promise<void>;
	adapters?: PlaybackOrchestratorAdapters;
}
export interface PlaybackPreparationControllerOptions {
	bus: Bus;
	isCurrentSession: (session: PlaybackSession, context: import("./bus").PlayerMessageContext) => boolean;
	/** True while `session` is still the player's latest session, even after it ended or stopped. */
	isLatestSession?: (session: PlaybackSession) => boolean;
	queueSnapshot: () => Track[];
	setQueueRelated: (tracks: Track[]) => void;
	debug?: DebugLogger;
}
export interface PlaybackSkipControllerOptions {
	bus: Bus;
	nextThroughBus: (ignoreLoop: boolean, context: import("./bus").PlayerMessageContext) => Promise<Track | null>;
	stopPlayback: (signal: AbortSignal) => void | Promise<void>;
	publishState: () => void;
	setWaitingForQueue: (waiting: boolean) => void;
}
export interface PlaybackTrackEndControllerOptions {
	bus: Bus;
	nextThroughBus: (ignoreLoop: boolean, context: import("./bus").PlayerMessageContext) => Promise<Track | null>;
	stopPlayback: (signal: AbortSignal) => void | Promise<void>;
	publishState: () => void;
	queueSnapshot: () => Track[];
	lifecycleSignal: AbortSignal;
}
export interface PlaybackPlayControllerOptions {
	bus: Bus;
	isWaitingForQueue: () => boolean;
	debug: DebugLogger;
	lifecycleSignal: AbortSignal;
	adapters?: PlaybackOrchestratorAdapters;
}
export interface SaveControllerOptions {
	middleware?: TrackMiddleware[];
	middlewareContext: import("./ziplayer").TrackMiddlewareContext;
	resolveStream: (track: Track, options?: { signal?: AbortSignal }) => Promise<StreamInfo | null | undefined>;
	resolveVideoStream: (track: Track, options?: { signal?: AbortSignal }) => Promise<StreamInfo | null | undefined>;
	ffmpegPath?: string | null;
	debug?: DebugLogger;
	bus?: Bus;
}
export interface QueueControllerOptions {
	bus?: Bus;
}
/** Collaborators of the shared `PreloadController` (both are process-wide singletons too). */
export interface PreloadControllerOptions {
	loader: TrackLoader;
	manager: PreloadManager;
	/** Process-wide debug sink; see `traceBusSignal` in BusContract for the log format used. */
	debug?: DebugLogger;
}
export interface TransitionControllerOptions {
	enabled?: boolean;
	durationMs?: number;
	smartEnabled?: boolean;
	genreAware?: boolean;
	beatAlign?: boolean;
	baseDurationMs?: number;
	minDurationMs?: number;
	maxDurationMs?: number;
	beatAlignMaxWaitMs?: number;
	genreDurations?: Record<string, number>;
	bus?: Bus;
}
export interface TransitionPlan {
	enabled: boolean;
	durationMs: number;
	waitForBeat: boolean;
	beatAlignMaxWaitMs: number;
}
export interface TTSControllerOptions {
	pluginManager: PluginManager;
	extensionManager?: ExtensionManager;
	connection?: VoiceConnection | null;
	audioPlayer?: AudioPlayer;
	debug?: DebugLogger;
	maxTimeTts?: number;
	volume?: number;
	interrupt?: boolean;
	bus?: Bus;
}
export interface VolumeControllerOptions {
	initialVolume?: number;
	lowPerformance?: boolean;
	loudness?: PlayerOptions["loudnessNormalization"];
}
export interface FilterControllerOptions {
	ffmpegPath?: string | null;
	seekStartupTimeoutMs?: number;
	initialFilters?: (string | import("./filter").AudioFilter)[];
	onFilterApplied?: (filter: import("./filter").AudioFilter) => void;
	onFilterRemoved?: (filter: import("./filter").AudioFilter) => void;
	onFiltersCleared?: () => void;
	onProcessingError?: (error: Error) => void;
}
/**
 * Optional fallback adapters used when the corresponding controller RPC is not
 * registered on the bus (e.g. PreloadController / TTSController not wired up,
 * such as in standalone unit tests that construct a PlaybackOrchestrator
 * against a minimal bus). When the RPC exists on the bus it always takes
 * priority; adapters are only consulted via `bus.hasHandler(...)` graceful checks.
 */
export interface PlaybackOrchestratorAdapters {
	hasPreload?: (track: Track) => boolean;
	cancelPreload?: () => void;
	isTTS?: (track: Track) => boolean;
	playTTS?: (track: Track) => void | Promise<void>;
}
/** Collaborators of the shared `PlaybackOrchestrator` singleton. */
export interface PlaybackOrchestratorOptions {
	sessionController: PlaybackSessionController;
}
/** Per-player configuration handed to the shared `PlaybackOrchestrator` via `attach(playerId, options)`. */
export interface PlaybackOrchestratorAttachOptions {
	debug?: DebugLogger;
	adapters?: PlaybackOrchestratorAdapters;
}
export type { SharedControllerSet } from "./controllerSet";
export interface PromotedPreload {
	track: Track;
	stream: NodeJS.ReadableStream;
	streamInfo?: StreamInfo;
	streamId: string | null;
}
export type BusLatencyKind = "action" | "rpc" | "query" | "event";
export interface BusLatencyRecord {
	kind: BusLatencyKind;
	type: string;
	durationUs: number;
	requestId?: string;
	sessionId?: string;
	handler?: string;
	source?: string;
	timestamp: number;
}
export interface PlayerEventTraceInfo {
	sequence: number;
	fingerprint: string;
}
