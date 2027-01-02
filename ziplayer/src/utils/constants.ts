/** Shared timing and sizing defaults. Keep cache/timeout numbers here instead of repeating literals. */

const MINUTE_MS = 60 * 1000;

/** How long manager-level and extension-level search results stay cached. */
export const SEARCH_CACHE_TTL_MS = MINUTE_MS;
/** How long plugin and per-player search results stay cached (also the plugin `searchCacheTTL` default). */
export const PLUGIN_SEARCH_CACHE_TTL_MS = 2 * MINUTE_MS;
/** How long resolved stream info stays cached. */
export const STREAM_CACHE_TTL_MS = 5 * MINUTE_MS;
/** Maximum entries kept in the manager/extension caches before the oldest is evicted. */
export const MAX_CACHE_ENTRIES = 100;
/** Interval at which expired cache entries are pruned. */
export const CACHE_CLEANUP_INTERVAL_MS = 5 * MINUTE_MS;
/** Default time a stream may take to resolve before it is abandoned. */
export const DEFAULT_STREAM_TIMEOUT_MS = 5 * MINUTE_MS;

/** Centralized default values for `Player` and `PlayerManager` options. */
export const PLAYER_DEFAULTS = {
	leaveOnEnd: true,
	leaveOnEmpty: true,
	pauseOnEmpty: false,
	leaveTimeout: 100_000,
	volume: 100,
	quality: "high" as const,
	extractorTimeout: 50_000,
	cleanupInterval: MINUTE_MS,
	selfDeaf: true,
	selfMute: false,
	group: "default",
	lowPerformance: false,
	preload: {
		enabled: true,
	},
	fade: {
		volumeMs: 400,
		skipMs: 500,
	},
	crossfade: {
		enabled: true,
		durationMs: 500,
	},
	/** @deprecated */
	smartTransition: {
		enabled: false,
		minDurationMs: 0,
		maxDurationMs: 8000,
	},
	/** @deprecated */
	loudnessNormalization: {
		enabled: false,
		targetLUFS: -14,
		maxBoostDb: 6,
		maxCutDb: 12,
	},
	antiStuck: {
		enabled: true,
		maxRetries: 2,
		retryDelayMs: 1000,
		stuckTimeoutMs: 15_000,
		controlledSkipThreshold: 3,
	},
	tts: {
		mode: "priority" as const,
		lowPerformanceMode: "pause" as const,
		interrupt: true,
		backgroundVolume: 15,
		maxTimeTts: MINUTE_MS,
		fadeMs: 300,
		startTimeoutMs: 10_000,
	},
} as const;
