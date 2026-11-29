import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { Bus } from "../structures/Bus";
import type { PlaybackSession } from "../structures/PlaybackSession";
import type { PreloadManager } from "../structures/PreloadManager";
import type { StreamManager } from "../structures/StreamManager";
import type { PlaybackSessionController } from "../controller/PlaybackSessionController";
import type { TrackLoader } from "../structures/TrackLoader";
import type { PluginManager } from "../plugins";
import type { ExtensionManager } from "../extensions";
import type { PlayerOptions, Track, TrackMiddleware, StreamInfo } from "./index";
import type { DebugLogger } from "./debug";

export type { SharedControllerSet } from "./controllerSet";

/** Per-player configuration handed to the shared `ConnectionController` via `attach(playerId, options)`. */
export interface ConnectionControllerOptions {
	audioPlayer?: AudioPlayer;
	options?: Pick<PlayerOptions, "selfDeaf" | "selfMute" | "group">;
	debug?: DebugLogger;
	readyTimeoutMs?: number;
}

export interface LifecycleControllerOptions {
	bus: Bus;
	options: Pick<PlayerOptions, "leaveOnEnd" | "leaveOnEmpty" | "pauseOnEmpty" | "leaveTimeout">;
	debug?: DebugLogger;
}

/** Per-player resources handed to the shared `PlaybackController` via `attach(playerId, options)`. */
export interface PlaybackControllerOptions {
	audioPlayer?: AudioPlayer;
	stuckTimeoutMs?: number;
}

export interface StreamControllerOptions {
	streamManager?: StreamManager;
	bus?: Bus;
}

export interface AntiStuckControllerOptions {
	enabled?: boolean;
	maxRetries?: number;
	retryDelayMs?: number;
	reusePreloadFirst?: boolean;
	reduceQualityOnRetry?: boolean;
	controlledSkipThreshold?: number;
	bus?: Bus;
	/** Debug sink; see `traceBusSignal` in BusContract for the log format used. */
	debug?: DebugLogger;
}

export interface PlaybackStartControllerOptions {
	bus: Bus;
	sessionController: PlaybackSessionController;
	transitionEnabled: () => boolean;
	stopPlayback: (signal: AbortSignal, cancelPreload?: boolean) => void | Promise<void>;
	prepareTrack: (session: PlaybackSession, context: import("./bus").PlayerMessageContext) => Promise<void>;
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

/** Collaborators of the shared `PlaybackOrchestrator` singleton. */
export interface PlaybackOrchestratorOptions {
	sessionController: PlaybackSessionController;
}

/** Per-player configuration handed to the shared `PlaybackOrchestrator` via `attach(playerId, options)`. */
export interface PlaybackOrchestratorAttachOptions {
	debug?: DebugLogger;
}
