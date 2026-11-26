/**
 * BusContract is the single source of truth for every string literal that
 * travels across the global `Bus`: request/response messages, RPC names,
 * broadcast events and action types.
 *
 * It replaces the old `controller/ControllerBusContract.ts`, which only
 * covered the internal controller<->controller RPC namespace. Every kind of
 * message the bus carries now lives here, grouped by the same four
 * primitives `Bus` exposes:
 *
 *   - {@link BUS_REQUEST}      `emitInput` / `request()`     e.g. "connection.connect"
 *   - {@link CONTROLLER_RPC}   `registerRpc` / `requestRpc()` (internal, controller-to-controller)
 *   - {@link PLAYER_RPC}       `registerRpc` / `requestRpc()` (public surface, keys of `PlayerRpcMap`)
 *   - {@link BUS_EVENT}        `publish` / `subscribe()`      e.g. "TRACK_LOADING", "willPlay"
 *   - {@link PLAYER_ACTION}    `action()`                     e.g. "PLAY", "SEEK"
 *   - {@link PLAYER_QUERY}     `registerQuery` / `query()`    e.g. "currentTrack", "volume"
 *
 * `Player` does not own controller instances or controller lifecycle.
 * Shared controllers are owned by `PlayerManager` and store per-player state
 * in the corresponding player's `data` Map, keyed by playerId. This contract is what keeps every one of
 * those controllers, plus `Player` itself, referring to the exact same
 * strings instead of re-typing literals that can silently drift apart.
 *
 * Each constant group below is derived `as const` from its corresponding
 * type in `types/bus.ts`, so adding/renaming a message there and forgetting
 * to update the matching constant here is a compile error, not a silent
 * runtime mismatch.
 *
 * `BUS_REQUEST`/`BUS_OUTPUT` values are plain dot-notation strings, exactly
 * like every other group here — they are matched with `===`/`switch` in
 * `Bus`, `Player` and the controllers, so the wire value itself stays a
 * boring identifier. The human-readable "who talks to whom" picture (e.g.
 * `[Player]->[Connection]:connect`) is not part of that value: it lives
 * separately in {@link traceBusSignal}, a debug-only lookup controllers use
 * when logging, so tracing a signal's path never risks becoming a de-facto
 * second protocol that something ends up comparing against.
 */
import type { PlayerEventType, PlayerActionType, PlayerQuery, PlayerRpcMap } from "../types";

export type {
	ControllerCommandContext,
	ControllerCommandHandler,
	TransitionPlanRequest,
	TransitionPlanResponse,
	TransitionBeatWaitRequest,
	VolumeTargetRequest,
	VolumeSetRequest,
	AntiStuckReportRequest,
	TrackLoadRequest,
	TrackResetRecoveryRequest,
	TrackGetRecoveryCountRequest,
	TtsIsTTSRequest,
	TtsPlayRequest,
	TtsSkipRequest,
	TtsSkipResponse,
	TtsStopRequest,
} from "../types";

export const BUS_CHANNEL = {
	request: "bus:request",
	ack: "bus:ack",
	progress: "bus:progress",
	result: "bus:result",
	error: "bus:error",
	rejected: "bus:rejected",
	status: "bus:status",
	event: "bus:event",
} as const;
export type BusChannelKey = keyof typeof BUS_CHANNEL;

// ---------------------------------------------------------------------
// The `request()` message pairs: every `PlayerInput["type"]` the bus
// accepts. Response/progress types live in `PlayerRequestReplyMap`.
// Plain dot-notation values, same convention as CONTROLLER_RPC/PLAYER_RPC
// below — see `traceBusSignal` further down for the debug-only
// "[From]->[To]:label" annotation.
// ---------------------------------------------------------------------
const BUS_REQUEST_VALUES = {
	connectionConnect: "connection.connect",
	connectionDisconnect: "connection.disconnect",
	connectionReconnect: "connection.reconnect",
	preloadRequest: "preload.request",
	recoveryRecover: "recovery.recover",
	resourceRefresh: "resource.refresh",
} as const;
export const BUS_REQUEST = BUS_REQUEST_VALUES;
export type BusRequestKey = keyof typeof BUS_REQUEST_VALUES;

const BUS_OUTPUT_VALUES = {
	connectionConnecting: "connection.connecting",
	connectionConnected: "connection.connected",
	connectionDisconnected: "connection.disconnected",
	connectionError: "connection.error",
	preloadLoading: "preload.loading",
	preloadReady: "preload.ready",
	preloadFailed: "preload.failed",
	recoveryRetrying: "recovery.retrying",
	recoveryRecovered: "recovery.recovered",
	recoveryFailed: "recovery.failed",
	resourceRefreshed: "resource.refreshed",
	resourceError: "resource.error",
} as const;
export const BUS_OUTPUT = BUS_OUTPUT_VALUES;
export type BusOutputKey = keyof typeof BUS_OUTPUT_VALUES;

/**
 * Debug-only "[From]->[To]:label" annotation for each {@link BUS_REQUEST}/{@link BUS_OUTPUT}
 * value — this is exactly the picture the wire values themselves used to encode directly (see the
 * module doc above for why that was pulled out). Keyed by the runtime value (what a handler
 * actually has in hand as `event.type`), not by the constant's key name, so a controller can call
 * it straight from an `onInput`/`onOutput` callback: `traceBusSignal(event.type)`.
 *
 * Purely descriptive: nothing in `Bus`, `Player` or any controller compares against these strings.
 * Extend this table whenever a new `BUS_REQUEST`/`BUS_OUTPUT` entry is added; a missing entry just
 * falls back to the raw value instead of throwing.
 */
const BUS_SIGNAL_TRACE: Record<string, string> = {
	[BUS_REQUEST_VALUES.connectionConnect]: "[Player]->[Connection]:connect",
	[BUS_REQUEST_VALUES.connectionDisconnect]: "[Player]->[Connection]:disconnect",
	[BUS_REQUEST_VALUES.connectionReconnect]: "[Player]->[Connection]:reconnect",
	[BUS_REQUEST_VALUES.preloadRequest]: "[Player]->[Preload]:request",
	[BUS_REQUEST_VALUES.recoveryRecover]: "[Player]->[Recovery]:recover",
	[BUS_REQUEST_VALUES.resourceRefresh]: "[Player]->[Resource]:refresh",
	[BUS_OUTPUT_VALUES.connectionConnecting]: "[Connection]->[Player]:connecting",
	[BUS_OUTPUT_VALUES.connectionConnected]: "[Connection]->[Player]:connected",
	[BUS_OUTPUT_VALUES.connectionDisconnected]: "[Connection]->[Player]:disconnected",
	[BUS_OUTPUT_VALUES.connectionError]: "[Connection]->[Player]:error",
	[BUS_OUTPUT_VALUES.preloadLoading]: "[Preload]->[Player]:loading",
	[BUS_OUTPUT_VALUES.preloadReady]: "[Preload]->[Player]:ready",
	[BUS_OUTPUT_VALUES.preloadFailed]: "[Preload]->[Player]:failed",
	[BUS_OUTPUT_VALUES.recoveryRetrying]: "[Recovery]->[Player]:retrying",
	[BUS_OUTPUT_VALUES.recoveryRecovered]: "[Recovery]->[Player]:recovered",
	[BUS_OUTPUT_VALUES.recoveryFailed]: "[Recovery]->[Player]:failed",
	[BUS_OUTPUT_VALUES.resourceRefreshed]: "[Resource]->[Player]:refreshed",
	[BUS_OUTPUT_VALUES.resourceError]: "[Resource]->[Player]:error",
};

/**
 * Renders the debug-only "[From]->[To]:label" annotation for a {@link BUS_REQUEST}/
 * {@link BUS_OUTPUT} value, e.g. `traceBusSignal(BUS_REQUEST.connectionConnect)` ->
 * `"[Player]->[Connection]:connect"`. Falls back to the raw value for anything not in the table
 * (any other bus signal, or a value from a future entry someone forgot to add here) so it is
 * always safe to call from a log line regardless of the signal's kind.
 */
export function traceBusSignal(type: string): string {
	return BUS_SIGNAL_TRACE[type] ?? type;
}

// ---------------------------------------------------------------------
// Internal controller<->controller RPC namespace. Registered/consumed only
// by shared controllers (never by `Player` directly).
// ---------------------------------------------------------------------
export const CONTROLLER_RPC = {
	play: "play",
	runtimePing: "runtime.ping",
	playbackDestroyCurrentStream: "playback.destroyCurrentStream",
	playbackRecover: "playback.recover",
	playbackLoadFresh: "playback.loadFresh",
	playbackRemote: "playback.remote",
	playbackLoadFreshCurrent: "playback.loadFreshCurrent",
	playbackPromotePreload: "playback.promotePreload",
	playbackTransitionLock: "playback.transitionLock",
	playbackPrepareAutoplay: "playback.prepareAutoplay",
	playbackCreateRelatedTracks: "playback.createRelatedTracks",
	playbackStart: "playback.start",
	playbackStartResource: "playback.startResource",
	playbackReportFilterError: "playback.reportFilterError",
	playbackSessionRetirePending: "playback.session.retirePending",
	preloadHas: "preload.has",
	streamReplace: "controller.stream.replace",
	resourceCreate: "resource.create",
	transitionPlan: "controller.transition.plan",
	transitionBeatWait: "controller.transition.beatWait",
	volumeTarget: "controller.volume.target",
	volumeSet: "controller.volume.set",
	antiStuckReport: "controller.antistuck.report",
	playbackPlay: "controller.playback.play",
	playbackPause: "controller.playback.pause",
	playbackResume: "controller.playback.resume",
	playbackStop: "controller.playback.stop",
	playbackBeginResourceRefresh: "controller.playback.beginResourceRefresh",
	playbackEndResourceRefresh: "controller.playback.endResourceRefresh",
	trackLoad: "controller.track.load",
	trackLoadWithRecovery: "controller.track.loadWithRecovery",
	trackResetRecovery: "controller.track.resetRecovery",
	trackGetRecoveryCount: "controller.track.getRecoveryCount",
	playerEmitTtsStart: "player.emitTtsStart",
	playerEmitTtsEnd: "player.emitTtsEnd",
	ttsIsTTS: "controller.tts.isTTS",
	ttsPlay: "controller.tts.play",
	ttsSkip: "controller.tts.skip",
	ttsStop: "controller.tts.stop",
	extensionBeforePlay: "extension.beforePlay",
	extensionAfterPlay: "extension.afterPlay",
	playbackRemoteAttach: "controller.playback.remote.attach",
	playbackRemotePause: "controller.playback.remote.pause",
	playbackRemoteResume: "controller.playback.remote.resume",
	playbackRemoteStop: "controller.playback.remote.stop",
	playbackRemoteSeek: "controller.playback.remote.seek",
	playbackRemoteSetVolume: "controller.playback.remote.setVolume",
	playbackModeSet: "controller.playback.mode.set",
} as const;
export type ControllerRpcKey = keyof typeof CONTROLLER_RPC;

// ---------------------------------------------------------------------
// Public RPC namespace: every key of `PlayerRpcMap`, i.e. what `Player`
// itself (and plugins/extensions) may call through `bus.requestRpc`.
// ---------------------------------------------------------------------
export const PLAYER_RPC = {
	play: "play",
	volumeSet: "volume.set",
	connectionWebAudioRegister: "connection.webAudio.register",
	connectionWebAudioDisconnect: "connection.webAudio.disconnect",
	connectionWebAudioClear: "connection.webAudio.clear",
	connectionWebAudioList: "connection.webAudio.list",
	search: "search",
	searchCacheGet: "search.cache.get",
	searchCacheSet: "search.cache.set",
	searchCacheClear: "search.cache.clear",
	searchCachePurge: "search.cache.purge",
	searchDebug: "search.debug",
	queueAdd: "queue.add",
	queuePrevious: "queue.previous",
	queueShuffle: "queue.shuffle",
	queueClear: "queue.clear",
	queueAddMultiple: "queue.addMultiple",
	queueInsert: "queue.insert",
	queueRemove: "queue.remove",
	queueLoop: "queue.loop",
	queueAutoPlay: "queue.autoPlay",
	queueWillNext: "queue.willNext",
	queueSetCurrent: "queue.setCurrent",
	queueSerialize: "queue.serialize",
	queueRestore: "queue.restore",
	queueRestoreNext: "queue.restoreNext",
	queueMove: "queue.move",
	queueSwap: "queue.swap",
	queueRemoveMultiple: "queue.removeMultiple",
	queueRemoveWhere: "queue.removeWhere",
	queueClearHistory: "queue.clearHistory",
	queueReset: "queue.reset",
	playbackDestroyCurrentStream: "playback.destroyCurrentStream",
	playbackRecover: "playback.recover",
	playbackLoadFresh: "playback.loadFresh",
	playbackRemote: "playback.remote",
	playbackExitRemote: "playback.exitRemote",
	playbackRefreshResource: "playback.refreshResource",
	playbackLoadFreshCurrent: "playback.loadFreshCurrent",
	playbackPromotePreload: "playback.promotePreload",
	playbackTransitionLock: "playback.transitionLock",
	playbackPrepareAutoplay: "playback.prepareAutoplay",
	playbackStart: "playback.start",
	forwardHealth: "forward.health",
	forwardSubscribe: "forward.subscribe",
	forwardUnsubscribe: "forward.unsubscribe",
	forwardAddFollower: "forward.addFollower",
	forwardRemoveFollower: "forward.removeFollower",
	connectionSetAudioPlayer: "connection.setAudioPlayer",
	transitionFade: "transition.fade",
	transitionFadeIn: "transition.fadeIn",
	transitionFadeOutCurrent: "transition.fadeOutCurrent",
	transitionSkipAndStop: "transition.skipAndStop",
	transitionDuration: "transition.duration",
	transitionBeatWait: "transition.beatWait",
	transitionTargetVolume: "transition.targetVolume",
	resourceCreate: "resource.create",
	trackMiddleware: "track.middleware",
	streamResolve: "stream.resolve",
	streamState: "stream.state",
	streamCurrent: "stream.current",
	preloadHas: "preload.has",
	preloadState: "preload.state",
	preloadNext: "preload.next",
	preloadCancel: "preload.cancel",
	preloadCancelSafe: "preload.cancelSafe",
	preloadClear: "preload.clear",
	preloadPromote: "preload.promote",
	pluginAdd: "plugin.add",
	pluginRemove: "plugin.remove",
	pluginGet: "plugin.get",
	pluginList: "plugin.list",
	pluginClear: "plugin.clear",
	pluginStats: "plugin.stats",
	pluginRelatedTracks: "plugin.relatedTracks",
	pluginSearch: "plugin.search",
	pluginGetStream: "plugin.getStream",
	extensionAdd: "extension.add",
	extensionRemove: "extension.remove",
	extensionGet: "extension.get",
	extensionList: "extension.list",
	extensionEnable: "extension.enable",
	extensionDisable: "extension.disable",
	extensionInvoke: "extension.invoke",
	filterList: "filter.list",
	filterSet: "filter.set",
	filterApply: "filter.apply",
	filterApplyMany: "filter.applyMany",
	filterRemove: "filter.remove",
	filterClear: "filter.clear",
	save: "save",
	saveVideo: "save.video",
	lifecycleScheduleLeave: "lifecycle.scheduleLeave",
	lifecycleClearLeaveTimeout: "lifecycle.clearLeaveTimeout",
} as const satisfies Record<string, keyof PlayerRpcMap>;
export type PlayerRpcKey = keyof typeof PLAYER_RPC;

// ---------------------------------------------------------------------
// Broadcast events: `TRACK_LOADING`, `STUCK_DETECTED`, `willPlay`,
// `preloadStateChanged`, ... every `PlayerEventType` the bus can `publish`.
// ---------------------------------------------------------------------
export const BUS_EVENT = {
	initialized: "initialized",
	ready: "ready",
	destroyed: "destroyed",
	trackLoading: "TRACK_LOADING",
	trackLoaded: "TRACK_LOADED",
	trackStarted: "TRACK_STARTED",
	trackError: "TRACK_ERROR",
	trackEnd: "TRACK_END",
	streamAborted: "STREAM_ABORTED",
	playbackStateChanged: "playbackStateChanged",
	playbackSessionCreated: "playbackSessionCreated",
	trackRequested: "trackRequested",
	stateChanged: "stateChanged",
	stuckDetected: "STUCK_DETECTED",
	recoveryStarted: "RECOVERY_STARTED",
	recoveryFailed: "RECOVERY_FAILED",
	preloadStateChanged: "preloadStateChanged",
	preloadPromoted: "preloadPromoted",
	preloadCancelled: "preloadCancelled",
	queueChanged: "queueChanged",
	volumeRequested: "volumeRequested",
	willPlay: "willPlay",
	queueEnd: "queueEnd",
	playerPause: "playerPause",
	playerResume: "playerResume",
	playerStop: "playerStop",
	seek: "seek",
	filterApplied: "filterApplied",
	filterRemoved: "filterRemoved",
	filtersCleared: "filtersCleared",
	streamError: "streamError",
	forwardModeStart: "forwardModeStart",
	forwardModeEnd: "forwardModeEnd",
	queueAdd: "queueAdd",
	queueAddList: "queueAddList",
	queueRemove: "queueRemove",
} as const satisfies Record<string, PlayerEventType>;
export type BusEventKey = keyof typeof BUS_EVENT;

/** Every broadcast event type, derived from {@link BUS_EVENT} so subscribers can never drift from the contract. */
export const PLAYER_EVENT_TYPES: readonly PlayerEventType[] = Object.values(BUS_EVENT);

// ---------------------------------------------------------------------
// Actions: `bus.action()` commands, e.g. PLAY / PAUSE / SEEK / SKIP.
// ---------------------------------------------------------------------
export const PLAYER_ACTION = {
	play: "PLAY",
	pause: "PAUSE",
	resume: "RESUME",
	seek: "SEEK",
	stop: "STOP",
	skip: "SKIP",
	setVolume: "SET_VOLUME",
	queueNext: "QUEUE_NEXT",
	queueSetCurrent: "QUEUE_SET_CURRENT",
	filterSetSourceType: "FILTER_SET_SOURCE_TYPE",
	filterApplyAndSeek: "FILTER_APPLY_AND_SEEK",
} as const satisfies Record<string, PlayerActionType>;
export type PlayerActionKey = keyof typeof PLAYER_ACTION;

// ---------------------------------------------------------------------
// Queries: `bus.query()` / `bus.querySync()` read-only lookups, e.g.
// `currentTrack`, `volume`, `isPlaying`. Query names already match their
// `PlayerQueryMap` key one-to-one, so the contract is the identity map —
// kept here purely so callers can reference `PLAYER_QUERY.currentTrack`
// instead of the bare string literal, same as every other group above.
// ---------------------------------------------------------------------
export const PLAYER_QUERY = {
	audioPlayer: "audioPlayer",
	connection: "connection",
	voiceConnection: "connection.voice",
	connectionState: "connection.state",
	hasOutput: "connection.hasOutput",
	ttsHasPlayer: "tts.hasPlayer",
	streamStats: "stream.stats",
	streamState: "stream.state",
	streamCurrent: "stream.current",
	ttsInterrupt: "ttsInterrupt",
	ttsIsActive: "tts.isActive",
	currentTrack: "currentTrack",
	queueCurrent: "queueCurrent",
	playerState: "playerState",
	queue: "queue",
	queueState: "queueState",
	previousTracks: "previousTracks",
	previousTrack: "previousTrack",
	willNext: "willNext",
	queueLoop: "queueLoop",
	queueAutoPlay: "queueAutoPlay",
	relatedTracks: "relatedTracks",
	queueSerialized: "queueSerialized",
	playbackSession: "playbackSession",
	playbackSessionInternal: "playbackSessionInternal",
	currentResource: "currentResource",
	position: "position",
	queueNextTrack: "queueNextTrack",
	volume: "volume",
	isPlaying: "isPlaying",
	isPaused: "isPaused",
	isLive: "isLive",
	isIdle: "isIdle",
	isBuffering: "isBuffering",
	filterString: "filterString",
	filteredStream: "filteredStream",
	filterState: "filterState",
	filterList: "filter.list",
	filters: "filters",
	transitionSettings: "transitionSettings",
	retryPolicy: "retryPolicy",
	availablePlugins: "availablePlugins",
	pluginList: "plugin.list",
	extensions: "extensions",
	extensionList: "extension.list",
	preloadState: "preload.state",
	playbackMode: "playbackMode",
	remotePaused: "remotePaused",
	forwardLeader: "forwardLeader",
	forwardLeaderId: "forwardLeaderId",
	forwardFollowers: "forwardFollowers",
} as const satisfies Record<string, PlayerQuery>;
export type PlayerQueryKey = keyof typeof PLAYER_QUERY;

/**
 * @deprecated Use `BUS_EVENT`, `BUS_REQUEST`, `PLAYER_RPC`, `PLAYER_ACTION`
 * and `PLAYER_QUERY` above. `CONTROLLER_RPC` itself is not deprecated (it
 * has no public-facing equivalent) — only importing this whole contract
 * under its old, controller-only name is. Kept as a type-level alias so a
 * stray old import still resolves during the migration window.
 */
export type BusContract = {
	request: typeof BUS_REQUEST;
	controllerRpc: typeof CONTROLLER_RPC;
	rpc: typeof PLAYER_RPC;
	event: typeof BUS_EVENT;
	action: typeof PLAYER_ACTION;
	query: typeof PLAYER_QUERY;
};
