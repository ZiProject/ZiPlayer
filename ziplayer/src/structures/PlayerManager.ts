import { EventEmitter } from "events";
import { LRUCache } from "lru-cache";
import { Player } from "./Player";
import { Bus } from "./Bus";
import { PlayerData, PlayerDataRegistry, playerDataMap } from "./PlayerDataRegistry";
import {
	PlaybackMode,
	PlayerManagerOptions,
	PlayerOptions,
	SourcePlugin,
	SearchResult,
	ManagerEvents,
	PlayerStats,
	type PlaybackMirrorOptions,
	type TrackMiddleware,
	type PlayerDebugLevel,
	normalizeTrackMiddleware,
	SharedControllerSet,
	SourcePluginLike,
	type TrackRequester,
	type Track,
	type StreamInfo,
	normalizeStreamInfo,
} from "../types";
import type { BaseExtension } from "../extensions";
import { PlayerEventDebug } from "../controller/PlayerEventDebug";
import { BusLatencyTrace } from "../controller/BusLatencyTrace";
import { TrackLoader } from "./TrackLoader";
import { TrackResolver } from "./TrackResolver";
import { PlaybackController } from "../controller/PlaybackController";
import { StreamController } from "../controller/StreamController";
import { FilterController } from "../controller/FilterController";
import { QueueController } from "../controller/QueueController";
import { AntiStuckController } from "../controller/AntiStuckController";
import { TransitionController } from "../controller/TransitionController";
import { VolumeController } from "../controller/VolumeController";
import { PreloadController } from "../controller/PreloadController";
import { ConnectionController } from "../controller/ConnectionController";
import { LifecycleController } from "../controller/LifecycleController";
import { ForwardController } from "../controller/ForwardController";
import { TTSController } from "../controller/TTSController";
import { PlayerEventBridge } from "../controller/PlayerEventBridge";
import { ResourceRefreshController } from "../controller/ResourceRefreshController";
import { PluginController } from "../controller/PluginController";
import { ExtensionController } from "../controller/ExtensionController";
import { SearchController } from "../controller/SearchController";
import { StreamManager } from "./StreamManager";
import { PreloadManager } from "./PreloadManager";
import { ExtensionManager } from "../extensions";
import { PlaybackOrchestrator } from "./PlaybackOrchestrator";
import { SaveController } from "../controller/SaveController";
import { PlaybackSessionController } from "../controller/PlaybackSessionController";
import { GlobalControllerRegistry } from "../controller/GlobalControllerRegistry";
import { BUS_EVENT, BUS_OUTPUT, CONTROLLER_RPC, PLAYER_RPC } from "./BusContract";
import { createAudioPlayer, NoSubscriberBehavior } from "@discordjs/voice";
import { getRequesterId, withTrackRequester } from "../utils/requester";
import { TtlCache } from "../utils/cache";
import { DEFAULT_STREAM_TIMEOUT_MS, MAX_CACHE_ENTRIES, SEARCH_CACHE_TTL_MS } from "../utils/constants";

export function createSharedControllers(params: {
	options?: PlayerManagerOptions;
	debugSink?: (...args: any[]) => void;
	bus?: Bus;
	busLatencyTrace?: BusLatencyTrace;
	owner?: PlayerManager;
	plugins?: readonly SourcePluginLike[];
	pluginDebug?: (...args: any[]) => void;
}): SharedControllerSet {
	const bus = params.bus ?? new Bus(params.busLatencyTrace);
	const sessionController = new PlaybackSessionController(bus);
	const preloadManager = new PreloadManager(bus);
	const trackLoader = new TrackLoader(bus, preloadManager);
	const preloadController = new PreloadController(bus, { loader: trackLoader, manager: preloadManager, debug: params.debugSink });
	const playbackController = new PlaybackController(bus);
	const connectionController = new ConnectionController(bus, params.debugSink);
	const trackResolver = new TrackResolver(bus);
	const orchestrator = new PlaybackOrchestrator(bus, { sessionController });

	return {
		bus,
		connection: connectionController,
		playback: playbackController,
		preload: preloadController,
		preloadManager,
		trackLoader,
		trackResolver,
		orchestrator,

		queue: new QueueController(bus),
		volume: new VolumeController(bus),
		filter: new FilterController(bus),
		transition: new TransitionController(bus),
		antiStuck: new AntiStuckController(bus),
		stream: new StreamController(bus),
		save: new SaveController(bus),
		lifecycle: new LifecycleController(bus),
		tts: new TTSController(bus),
		search: new SearchController(bus),
		forward: new ForwardController(bus),
		resourceRefresh: new ResourceRefreshController(bus),
		eventBridge: new PlayerEventBridge(bus),
		plugin: new PluginController(bus, params.owner, params.plugins, params.pluginDebug, {
			extractorTimeout: params.options?.extractorTimeout,
		}),
		extension: new ExtensionController(bus),
		session: sessionController,
	};
}

const GLOBAL_MANAGER_KEY: symbol = Symbol.for("ziplayer.PlayerManager.instance");
/** Bus routing id for manager-level search; never attached as a Player. */
const MANAGER_SEARCH_ID = "__ziplayer_search__";

export const getGlobalManager = (): PlayerManager | null => {
	try {
		const instance = (globalThis as any)[GLOBAL_MANAGER_KEY];
		if (!instance) {
			return null;
		}
		return instance as PlayerManager;
	} catch (error) {
		console.error("[PlayerManager] Error getting global instance:", error);
		return null;
	}
};

const setGlobalManager = (instance: PlayerManager): void => {
	try {
		(globalThis as any)[GLOBAL_MANAGER_KEY] = instance;
	} catch (error) {
		console.error("[PlayerManager] Error setting global instance:", error);
	}
};

export declare interface PlayerManager {
	on<K extends keyof ManagerEvents>(event: K, listener: (...args: ManagerEvents[K]) => void): this;
	emit<K extends keyof ManagerEvents>(event: K, ...args: ManagerEvents[K]): boolean;
}

class PlayerMonitoring {
	constructor(private readonly bus: Bus) {}

	getSnapshot(): PlayerStats {
		const playbackSlots = playerDataMap<any>(this.bus, "controller.playback.slots");
		const queueStates = playerDataMap<any>(this.bus, "controller.queue.states");
		const streamStates = playerDataMap<any>(this.bus, "controller.stream.states");
		const preloadStates = playerDataMap<any>(this.bus, "controller.preload.states");
		const transitionStates = playerDataMap<any>(this.bus, "controller.transition.states");
		const forwardStates = playerDataMap<any>(this.bus, "controller.forward.states");
		const connectionSlots = playerDataMap<any>(this.bus, "controller.connection.slots");

		let playing = 0;
		let paused = 0;
		let idle = 0;
		for (const slot of playbackSlots.values()) {
			const status = slot?.audioPlayer?.state?.status;
			if (status === "playing") playing++;
			else if (status === "paused") paused++;
			else idle++;
		}

		let totalTracks = 0;
		for (const state of queueStates.values()) {
			totalTracks += state?.tracks?.length ?? 0;
		}

		let activeStreams = 0;
		let loadingStreams = 0;
		for (const state of streamStates.values()) {
			if (state?.active) activeStreams++;
			const stats = state?.streamManager?.getStats?.();
			if (stats && typeof stats.active === "number") activeStreams += stats.active;
			if (stats && typeof stats.loading === "number") loadingStreams += stats.loading;
		}

		let activePreload = 0;
		for (const state of preloadStates.values()) {
			if (state?.preload || state?.generation) activePreload++;
		}

		let activeTransitions = 0;
		for (const settings of transitionStates.values()) {
			if (settings?.enabled) activeTransitions++;
		}

		let leader = 0;
		let follower = 0;
		const forwardHealthStatus: any[] = [];
		for (const [playerId, state] of forwardStates.entries()) {
			const role = state?.followers?.size > 0 ? "leader" : state?.leaderId ? "follower" : "none";
			if (role === "leader") leader++;
			if (role === "follower") follower++;
			forwardHealthStatus.push({
				guildId: playerId,
				healthy: true,
				role,
				issues: [],
				details: {
					leaderId: state?.leaderId,
					followerCount: state?.followers?.size ?? 0,
					connectionState: connectionSlots.get(playerId)?.connection?.state?.status,
				},
			});
		}

		let connectedPlayers = 0;
		for (const slot of connectionSlots.values()) {
			if (slot?.connection || (slot?.webAudioOutputs?.size ?? 0) > 0) connectedPlayers++;
		}

		const players = playbackSlots.size || connectionSlots.size;

		return {
			players,
			totalPlayers: players,
			playback: { playing, paused, idle },
			streams: { active: activeStreams, loading: loadingStreams },
			queues: { totalTracks },
			preload: { active: activePreload },
			transitions: { active: activeTransitions },
			leader,
			follower,
			activePlayers: playing,
			pausedPlayers: paused,
			connectedPlayers,
			totalTracksInQueue: totalTracks,
			forwardHealthStatus,
		};
	}
}

/**
 * The main class for managing players across multiple Discord guilds.
 *
 * @example
 * // Basic setup with plugins and extensions
 * const manager = new PlayerManager({
 *   plugins: [
 *     new YouTubePlugin(),
 *     new SoundCloudPlugin(),
 *     new SpotifyPlugin(),
 *     new TTSPlugin({ defaultLang: "en" })
 *   ],
 *   extensions: [
 *     new voiceExt(null, { lang: "en-US" }),
 *     new lavalinkExt(null, {
 *       nodes: [{ host: "localhost", port: 2333, password: "youshallnotpass" }]
 *     })
 *   ],
 *   extractorTimeout: 10000,
 *   autoCleanup: true,
 *   cleanupInterval: 60000
 * });
 *
 * // Create a player for a guild
 * const player = await manager.create(guildId, {
 *   tts: { interrupt: true, volume: 1 },
 *   leaveOnEnd: true,
 *   leaveTimeout: 30000
 * });
 *
 * // Get existing player
 * const existingPlayer = manager.get(guildId);
 * if (existingPlayer) {
 *   await existingPlayer.play("Never Gonna Give You Up", userId);
 * }
 */
export class PlayerManager extends EventEmitter {
	private _debugLevel: PlayerDebugLevel = "info";
	/**
	 * Manager-wide PRIORITY hub. Every `this.debug(...)` call in this class routes through
	 * it, and each per-guild {@link Player} owns its own tracer seeded from this level.
	 */
	private readonly debugTracer = new PlayerEventDebug(
		undefined,
		"manager",
		(message, ...args) => {
			if (this.listenerCount("debug") > 0) {
				this.emit("debug", message, ...args);
				this.B_debug = true;
			}
		},
		"info",
	);
	/** Read-only access to the manager-level debug hub, e.g. for custom log sinks. */
	public get debugTracerInstance(): PlayerEventDebug {
		return this.debugTracer;
	}
	public get debugLevel(): PlayerDebugLevel {
		return this._debugLevel;
	}
	public set debugLevel(level: PlayerDebugLevel) {
		this._debugLevel = level;
		this.debugTracer.setDebugLevel(level);
	}
	private players: Map<string, Player> = new Map();
	private readonly playersByRoutingId: Map<string, Player> = new Map();
	public readonly bus: Bus;
	private readonly controllers: SharedControllerSet;
	private readonly monitoring: PlayerMonitoring;
	private disposed = false;
	private pendingPlayers: Map<string, Promise<Player>> = new Map();
	/** Teardowns still running; {@link dispose} waits for them before the Bus goes away. */
	private readonly pendingTeardowns = new Set<Promise<void>>();
	private readonly searchCache = new TtlCache<SearchResult>(SEARCH_CACHE_TTL_MS, MAX_CACHE_ENTRIES);

	public get sharedControllers(): SharedControllerSet {
		return this.controllers;
	}

	private readonly debugSink = (message?: any, ...optionalParams: any[]): void => {
		if (this.listenerCount("debug") > 0 || this.debugEnabled) {
			this.emit("debug", message, ...optionalParams);
		}
	};

	/**
	 * Shared LRU cache available to all registered plugins.
	 *
	 * Plugins should namespace their keys to avoid collisions, e.g.
	 * `youtube:video:${videoId}`.
	 *
	 * The cache only owns entries and evicts the least recently used ones
	 * when the maximum size is reached. Plugins remain responsible for
	 * choosing their key format and value types.
	 */
	public readonly cache = new LRUCache<string, object>({
		max: 500,
	});
	private cleanupInterval: NodeJS.Timeout | null = null;
	private statsInterval: NodeJS.Timeout | null = null;

	static async default(opt?: PlayerOptions): Promise<Player> {
		let globaldef = getGlobalManager();
		if (!globaldef) {
			globaldef = new PlayerManager({});
		}
		return await globaldef.create("default", opt);
	}

	/**
	 * Owns the "runtime.ping" heartbeat per attached playerId (own instance per manager, not the
	 * process-wide {@link GlobalControllerRegistry.global}, so `dispose()` only ever clears this
	 * manager's own entries). See the `runtime.ping` handler registered below for what "alive"
	 * means, and `attachPlayerControllers`/`teardownPlayer` for register/unregister.
	 */
	private readonly controllerRegistry = new GlobalControllerRegistry<SharedControllerSet>();
	private extensions: any[];
	private B_debug: boolean = false;
	private extractorTimeout: number = 10000;
	private autoCleanup: boolean = true;
	private cleanupTimeout: number = 60000; // 1 minute
	private enableSearchCache: boolean = true;
	private trackMiddlewareFromOptions: TrackMiddleware[] = [];

	private debug(message?: any, ...optionalParams: any[]): void {
		this.debugTracer.log("debug", "PlayerManager", message, ...optionalParams);
	}

	constructor(options: PlayerManagerOptions = {}) {
		super();
		this.controllers = createSharedControllers({
			options,
			debugSink: this.debugSink,
			busLatencyTrace: this.debugTracer.latencyTraceInstance,
			owner: this,
			plugins: options.plugins,
			pluginDebug: (message, ...args) => this.debug(message, ...args),
		});
		this.bus = this.controllers.bus;

		// Answers `GlobalControllerRegistry`'s heartbeat (see `controllerRegistry` above): a
		// playerId is "alive" only while this manager still tracks it. Throwing (instead of
		// resolving false) makes an unreachable/unknown playerId
		// behave like a real timeout to `GlobalControllerRegistry.ping()`, which only treats a
		// *rejected* request as unreachable.
		this.bus.handle<{ playerId?: string }, true>("PlayerManager", CONTROLLER_RPC.runtimePing, (_request, ctx) => {
			const id = ctx.playerId;
			const alive = this.playersByRoutingId.get(id)?.destroyed === false;
			if (!alive) throw new Error(`runtime.ping: player "${id}" is not tracked by this PlayerManager`);
			return true;
		});
		this.bus.onOutput(BUS_OUTPUT.connectionDisconnected, (event) => {
			if (
				event.type === BUS_OUTPUT.connectionDisconnected &&
				(event.reason === "destroyed" || event.reason === "leave-timeout")
			) {
				const player = this.playersByRoutingId.get(event.playerId);
				if (player && !player.destroyed) {
					void this.requestDestroy(player);
				}
			}
		});
		this.monitoring = new PlayerMonitoring(this.bus);

		this.extensions = options.extensions || [];
		this.extractorTimeout = options.extractorTimeout ?? 10000;
		this.autoCleanup = options.autoCleanup ?? true;
		this.cleanupTimeout = options.cleanupInterval ?? 60000;
		this.enableSearchCache = options.enableSearchCache ?? true;
		const pluginManager = this.controllers.plugin?.getSharedManager();
		if (!pluginManager) throw new Error("PluginController is unavailable");
		this.controllers.search?.attach(MANAGER_SEARCH_ID, {
			pluginManager,
			debug: (message, ...args) => this.debug(message, ...args),
			cacheEnabled: false,
		});
		this.trackMiddlewareFromOptions = normalizeTrackMiddleware(options.trackMiddleware);
		this.debugLevel = options.debugLevel ?? "info";
		// Setup auto cleanup
		if (this.autoCleanup) {
			this.startAutoCleanup();
		}

		// Setup stats collection (optional)
		if (options.enableStatsCollection) {
			this.startStatsCollection();
		}

		setGlobalManager(this);
		this.debug(
			`Initialized with ${this.controllers.plugin?.getPlugins().length ?? 0} plugins, ${this.extensions.length} extensions`,
		);
	}

	private resolveGuildId(guildOrId: string | { id: string }): string {
		if (typeof guildOrId === "string") return guildOrId;
		if (guildOrId && typeof guildOrId === "object" && "id" in guildOrId) return guildOrId.id;
		throw new Error("Invalid guild or guildId provided.");
	}

	private getSearchCacheKey(query: string): string {
		return query.toLowerCase().trim();
	}

	private getCachedSearch(query: string): SearchResult | null {
		if (!this.enableSearchCache) return null;

		const cached = this.searchCache.get(this.getSearchCacheKey(query));
		if (!cached) return null;
		this.debug(`[Cache] Search hit for: ${query}`);
		return cached;
	}

	private setCachedSearch(query: string, result: SearchResult): void {
		if (!this.enableSearchCache) return;

		this.searchCache.set(this.getSearchCacheKey(query), result);
		this.debug(`[Cache] Search stored for: ${query}`);
	}

	private clearExpiredCache(): void {
		const expiredCount = this.searchCache.pruneExpired();
		if (expiredCount > 0) {
			this.debug(`[Cache] Cleared ${expiredCount} expired search entries`);
		}
	}

	private startAutoCleanup(): void {
		if (this.cleanupInterval) {
			clearInterval(this.cleanupInterval);
		}

		this.cleanupInterval = setInterval(() => {
			this.cleanupInactivePlayers();
			this.clearExpiredCache();
		}, this.cleanupTimeout);

		this.cleanupInterval.unref?.();

		this.debug(`Auto-cleanup started with interval: ${this.cleanupTimeout}ms`);
	}

	private assertNotDisposed(): void {
		if (this.disposed) throw new Error("PlayerManager is disposed");
	}

	private startStatsCollection(): void {
		if (this.statsInterval) {
			clearInterval(this.statsInterval);
		}

		this.statsInterval = setInterval(() => {
			const stats = this.getStats();
			this.emit("stats", stats);
		}, 30000);

		this.statsInterval.unref?.();
	}

	private cleanupInactivePlayers(): void {
		for (const [guildId, player] of this.players) {
			if (player.playbackMode === PlaybackMode.FORWARD) continue;
			// Clean up players that are not playing and not connected
			if (!player.isPlaying && !player.connection && player.queueSize === 0) {
				const idleTime = Date.now() - ((player as any)._lastActivity || Date.now());
				if (idleTime > this.cleanupTimeout) {
					this.debug(`Cleaning up inactive player for guild: ${guildId}`);

					// Always go through destroy() so the shared controllers detach too.
					void this.destroy(guildId).catch((error) => {
						this.debug(`Failed to cleanup inactive player ${guildId}:`, error);
					});
				}
			}
		}
	}

	private attachPlayerControllers(
		playerId: string,
		options?: PlayerOptions,
		playerData: Map<string, unknown> = new PlayerData(),
	): void {
		PlayerDataRegistry.for(this.bus).attach(playerId, playerData);
		const channel = (tag: string, level: PlayerDebugLevel = "debug") => this.debugTracer.channel(tag, level);
		const middleware: TrackMiddleware[] = [
			...this.getTrackMiddlewareChain(),
			...(Array.isArray(options?.trackMiddleware) ? options?.trackMiddleware
			: options?.trackMiddleware ? [options?.trackMiddleware]
			: []),
		];
		const audioPlayer = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause, maxMissedFrames: 100 } });
		this.controllers.connection.attach(playerId, {
			audioPlayer,
			options: options ?? {},
			debug: channel("ConnectionController"),
		});
		this.controllers.playback.attach(playerId, {
			audioPlayer,
			stuckTimeoutMs: options?.antiStuck?.stuckTimeoutMs,
		});
		this.controllers.preload.attach(playerId);

		const streamManager = new StreamManager({
			maxConcurrentStreams: options?.maxStreamStore ?? 4,
			streamTimeout: DEFAULT_STREAM_TIMEOUT_MS,
			maxListenersPerStream: 15,
			enableMetrics: true,
			autoDestroy: true,
		});
		streamManager.on("debug", channel("StreamManager"));
		// Controllers own each manager as soon as it is created so partial attachment/
		// creation failure and repeated attach calls still release all prior resources.
		this.controllers.stream?.attach(playerId, streamManager);
		const pluginController = this.controllers.plugin;
		if (!pluginController) throw new Error("PluginController is unavailable");
		const pluginManager = pluginController.attach(playerId, streamManager, {
			extractorTimeout: options?.extractorTimeout,
		});
		const extensionManager = new ExtensionManager(null as any, this, channel("Extensions"));
		this.controllers.extension?.attach(playerId, extensionManager);
		const isLowPerf = Boolean(options?.lowPerformance || options?.quality === "low");
		this.controllers.preloadManager.attach(playerId, {
			streamManager,
			debug: channel("Preload"),
			isDestroyed: () => this.disposed || !this.controllers.stream?.has(playerId),
			isEnabled: () =>
				isLowPerf && (options?.preload?.autoDisableInLowPerformance ?? true) ? false : (options?.preload?.enabled ?? true),
		});
		this.controllers.orchestrator.attach(playerId, { debug: channel("PlaybackOrchestrator") });
		this.controllers.trackLoader.attach(playerId, {
			middleware,
			context: { playerId, manager: this } as any,
			resolvers: [
				(track, session) => this.bus.dispatch(playerId, PLAYER_RPC.streamResolve, { track }, { signal: session.signal }),
			],
			debug: channel("TrackLoader"),
		});
		this.controllers.trackResolver.attach(playerId, {
			streamManager,
			pluginManager,
			extensionManager,
			isDestroyed: () => this.disposed || !this.controllers.trackResolver.has(playerId),
		});

		this.controllers.lifecycle?.attach(playerId, options ?? {}, channel("LifecycleController"));
		this.controllers.forward?.attach(playerId);
		this.controllers.tts?.attach(playerId, {
			pluginManager,
			extensionManager,
			audioPlayer,
			debug: channel("TTSController"),
			maxTimeTts: options?.tts?.maxTimeTts,
			volume: options?.tts?.volume ?? options?.volume ?? 100,
		});
		this.controllers.queue?.attach(playerId);
		this.controllers.transition?.attach(playerId, {
			enabled:
				isLowPerf && (options?.crossfade?.autoDisableInLowPerformance ?? true) ?
					false
				:	(options?.crossfade?.enabled ?? options?.crossfade?.autoEnable ?? true),
			durationMs: options?.crossfade?.durationMs,
			smartEnabled: options?.smartTransition?.enabled ?? true,
			genreAware: options?.smartTransition?.genreAware ?? true,
			beatAlign: options?.smartTransition?.beatAlign ?? true,
			baseDurationMs: options?.smartTransition?.baseDurationMs ?? options?.crossfade?.durationMs,
			minDurationMs: options?.smartTransition?.minDurationMs,
			maxDurationMs: options?.smartTransition?.maxDurationMs,
			beatAlignMaxWaitMs: options?.smartTransition?.beatAlignMaxWaitMs,
			genreDurations: options?.smartTransition?.genreDurations,
		});
		this.controllers.volume?.attach(playerId, {
			initialVolume: options?.volume ?? 100,
			lowPerformance: isLowPerf,
			loudness: options?.loudnessNormalization,
		});
		this.controllers.antiStuck?.attach(playerId, { ...options?.antiStuck, debug: channel("AntiStuckController") });
		this.controllers.save?.attach(playerId, {
			middleware: [async (track) => this.bus.dispatch(playerId, PLAYER_RPC.trackMiddleware, { track })],
			middlewareContext: { playerId, manager: this } as any,
			resolveStream: (track, options) =>
				this.bus.dispatch(playerId, PLAYER_RPC.pluginGetStream, { track }, { signal: options?.signal }),
			resolveVideoStream: (track, options) => pluginManager.getVideo(track, { playerId, signal: options?.signal }),
			debug: channel("SaveController"),
		});
		this.controllers.filter?.attach(playerId, undefined, channel("FilterController"), {
			ffmpegPath: options?.ffmpegPath,
			initialFilters: Array.isArray(options?.filters) ? options?.filters : [],
			onFilterApplied: (filter) => this.bus.event(playerId, { type: BUS_EVENT.filterApplied, filter }),
			onFilterRemoved: (filter) => this.bus.event(playerId, { type: BUS_EVENT.filterRemoved, filter }),
			onFiltersCleared: () => this.bus.event(playerId, { type: BUS_EVENT.filtersCleared }),
			onProcessingError: (error) => {
				void this.bus.dispatch(playerId, CONTROLLER_RPC.playbackReportFilterError, { error }).catch(() => undefined);
			},
		});
		this.controllers.session?.attach(playerId);
		this.controllers.resourceRefresh?.attach(playerId);
		this.controllers.search?.attach(playerId, {
			extensionManager,
			pluginManager,
			debug: channel("SearchController"),
		});
		this.controllers.eventBridge?.attach(playerId, this.debugTracer);
	}

	private registerPlayerHeartbeat(playerId: string): void {
		this.controllerRegistry.register(playerId, this.bus, this.controllers, () => {
			const player = this.playersByRoutingId.get(playerId) ?? null;
			this.playersByRoutingId.delete(playerId);
			if (player) this.players.delete(player.playerId);
			return this.runTeardown(playerId, player).catch((error) =>
				this.debug(`Error disposing unreachable player ${playerId}:`, error),
			);
		});
	}

	/**
	 * Create a new player for a guild
	 *
	 * @param {string | {id: string}} guildOrId - Guild ID or guild object
	 * @param {PlayerOptions} options - Player configuration options
	 * @returns {Promise<Player>} The created player instance
	 */
	async create(guildOrId: string | { id: string }, options?: PlayerOptions): Promise<Player> {
		const guildId = this.resolveGuildId(guildOrId);
		this.assertNotDisposed();

		if (guildId === MANAGER_SEARCH_ID) {
			throw new Error(`Guild id "${MANAGER_SEARCH_ID}" is reserved for manager search.`);
		}

		if (this.players.has(guildId)) {
			this.debug(`Player already exists for guildId: ${guildId}, returning existing`);
			return this.players.get(guildId)!;
		}
		// Check if a player is already being created for this guild
		if (this.pendingPlayers.has(guildId)) {
			this.debug(`Player creation already in progress for guildId: ${guildId}, awaiting...`);
			return this.pendingPlayers.get(guildId)!;
		}
		if (this.controllerRegistry.has(guildId)) {
			throw new Error(`Guild id "${guildId}" is still reserved by an active player.`);
		}

		const creationPromise = (async () => {
			await Promise.resolve();
			let controllersAttached = false;
			let created: Player | null = null;
			try {
				this.assertNotDisposed();
				this.debug(`Creating player for guildId: ${guildId}`);
				const playerId = guildId;
				const playerData = new PlayerData();

				controllersAttached = true;
				this.attachPlayerControllers(playerId, options, playerData);

				const player = new Player(playerId, this.bus, options, this, playerData);
				created = player;
				this.controllers.extension?.getManager(playerId)?.attachPlayer(player);
				this.controllers.eventBridge?.attachPlayer(playerId, player);

				// Activate extensions
				let extsToActivate: any[] = [];
				const optExts = (options as any)?.extensions as any[] | string[] | undefined;

				if (Array.isArray(optExts)) {
					if (optExts.length === 0) {
						extsToActivate = [];
					} else if (typeof optExts[0] === "string") {
						const wanted = new Set(optExts as string[]);
						extsToActivate = this.extensions.filter((ext) => {
							const name = typeof ext === "function" ? ext.name : ext?.name;
							return !!name && wanted.has(name);
						});
					} else {
						extsToActivate = optExts;
					}
				} else {
					// No extensions specified in options
					extsToActivate = [];
				}

				const extensionAttachments: Promise<void>[] = [];
				for (const ext of extsToActivate) {
					this.assertNotDisposed();
					let instance = ext;
					if (typeof ext === "function") {
						try {
							instance = new ext(player);
						} catch (e) {
							this.debug(`Extension constructor error for ${ext.name}:`, e);
							continue;
						}
					}

					if (typeof ext === "string") {
						try {
							instance = this.extensions.find((e) => (typeof e === "function" ? e.name : e?.name) === ext);
						} catch (e) {
							this.debug(`Extension constructor error for ${ext}:`, e);
							continue;
						}
					}

					if (instance && typeof instance === "object") {
						const extInstance = instance as BaseExtension;
						extensionAttachments.push(player.attachExtension(extInstance));
					}
				}
				await Promise.all(extensionAttachments);

				// Last check before the player becomes visible: from here on dispose() sees it and tears it down.
				this.assertNotDisposed();

				// Forward all player events to manager
				this.setupEventForwarding(player, guildId);

				// Mark last activity
				(player as any)._lastActivity = Date.now();

				this.players.set(guildId, player);
				this.playersByRoutingId.set(player.routingPlayerId, player);
				this.registerPlayerHeartbeat(player.routingPlayerId);
				this.debug(`Player created for guildId: ${guildId}`);
				return player;
			} catch (error) {
				// Not registered in `players`, so nobody else will release what was attached.
				if (controllersAttached) {
					await this.runTeardown(guildId, created).catch((err) =>
						this.debug(`Error rolling back player creation for ${guildId}:`, err),
					);
				}
				throw error;
			} finally {
				this.pendingPlayers.delete(guildId);
			}
		})();

		this.pendingPlayers.set(guildId, creationPromise);
		return creationPromise;
	}

	private setupEventForwarding(player: Player, guildId: string): void {
		const originalEmit = player.emit.bind(player);

		player.emit = ((event: string | symbol, ...args: any[]) => {
			const result = originalEmit(event, ...args);

			if (typeof event === "string" && this.listenerCount(event as keyof ManagerEvents) > 0) {
				if (event === "debug") {
					(this.emit as any)(event, ...args);
				} else {
					(this.emit as any)(event, player, ...args);
				}
			}

			return result;
		}) as Player["emit"];

		player.on("playerDestroy", () => {
			// Forward links are released in teardownPlayer() (they need the controllers still attached).
			// Safety net: a no-op when the manager already tore this player down.
			void this.destroy(player.playerId).catch(() => undefined);
			this.debug(`Player destroyed for guildId: ${player.playerId}`);
		});

		player.on("trackStart", () => {
			player._lastActivity = Date.now();
		});
	}
	/**
	 * Get an existing player for a guild
	 *
	 * @param {string | {id: string}} guildOrId - Guild ID or guild object
	 * @returns {Player | undefined} The player instance or undefined if not found
	 */
	get(guildOrId: string | { id: string }): Player | undefined {
		const guildId = this.resolveGuildId(guildOrId);
		const player = this.players.get(guildId);
		if (player) {
			(player as any)._lastActivity = Date.now();
		}
		return player;
	}

	/**
	 * Get an existing player for a guild (alias for get)
	 */
	getPlayer(guildOrId: string | { id: string }): Player | undefined {
		return this.get(guildOrId);
	}

	/**
	 * Change a managed player's public identifier without reattaching controllers or interrupting playback.
	 * Controller state and in-flight work continue using the original internal routing key.
	 */
	public changePlayerId(currentPlayerId: string | { id: string }, newPlayerId: string | { id: string }): Player {
		this.assertNotDisposed();
		const currentId = this.resolveGuildId(currentPlayerId);
		const player = this.players.get(currentId);
		if (!player) throw new Error(`No player exists for id "${currentId}".`);
		if (player.destroyed) throw new Error("Cannot change playerId on a destroyed player.");
		const nextId =
			typeof newPlayerId === "object" && newPlayerId && "id" in newPlayerId ? (newPlayerId as { id: string }).id : newPlayerId;
		if (typeof nextId !== "string" || !nextId.trim()) {
			throw new TypeError("newPlayerId must be a non-empty string.");
		}
		if (nextId === MANAGER_SEARCH_ID) {
			throw new Error(`Guild id "${MANAGER_SEARCH_ID}" is reserved for manager search.`);
		}
		if (nextId === currentId) return player;
		if (
			this.players.has(nextId) ||
			this.pendingPlayers.has(nextId) ||
			(this.playersByRoutingId.has(nextId) && nextId !== player.routingPlayerId) ||
			(this.controllerRegistry.has(nextId) && nextId !== player.routingPlayerId)
		) {
			throw new Error(`A player or active player state already exists for id "${nextId}".`);
		}

		this.bus.replacePlayerIdAlias(currentId, nextId, player.routingPlayerId);
		this.players.delete(currentId);
		this.players.set(nextId, player);
		player.updatePlayerId(nextId);
		player.emit("playerIdChange", nextId, currentId);
		this.debug(`Changed player id from "${currentId}" to "${nextId}" without interrupting playback.`);
		return player;
	}

	/**
	 * Get all players
	 *
	 * @returns {Player[]} All player instances
	 */
	getAll(): Player[] {
		return Array.from(this.players.values());
	}

	/**
	 * Alias for getAll
	 */
	getall(): Player[] {
		return this.getAll();
	}

	/**
	 * Get players by filter
	 *
	 * @param {(player: Player) => boolean} filter - Filter function
	 * @returns {Player[]} Filtered player instances
	 */
	getPlayersByFilter(filter: (player: Player) => boolean): Player[] {
		return this.getAll().filter(filter);
	}

	/**
	 * Get players in a voice channel
	 *
	 * @param {string} channelId - Voice channel ID
	 * @returns {Player[]} Players in the channel
	 */
	getPlayersInChannel(channelId: string): Player[] {
		return this.getAll().filter((p) => p.connection?.joinConfig.channelId === channelId);
	}

	/**
	 * Destroy a player and clean up resources
	 *
	 * @param {string | {id: string}} guildOrId - Guild ID or guild object
	 * @returns {boolean} True if player was destroyed, false if not found
	 */
	delete(guildOrId: string | { id: string }): boolean {
		const guildId = this.resolveGuildId(guildOrId);
		const player = this.players.get(guildId);

		if (player) {
			this.debug(`Deleting player for guildId: ${guildId}`);
			void this.destroy(guildId).catch((error) => this.debug(`Error destroying player ${guildId}:`, error));
			return true;
		}
		return false;
	}

	/**
	 * Destroy multiple players by filter
	 *
	 * @param {(player: Player) => boolean} filter - Filter function
	 * @returns {number} Number of players destroyed
	 */
	deleteWhere(filter: (player: Player) => boolean): number {
		const toDelete = this.getPlayersByFilter(filter);
		let count = 0;

		for (const player of toDelete) {
			const playerId = player.playerId;
			void this.destroy(playerId).catch((error) => this.debug(`Error destroying player ${playerId}:`, error));
			count++;
		}

		if (count > 0) {
			this.debug(`Deleted ${count} players by filter`);
		}
		return count;
	}

	/**
	 * Check if a player exists for a guild
	 *
	 * @param {string | {id: string}} guildOrId - Guild ID or guild object
	 * @returns {boolean} True if player exists
	 */
	has(guildOrId: string | { id: string }): boolean {
		const guildId = this.resolveGuildId(guildOrId);
		return this.players.has(guildId);
	}

	/**
	 * Get number of players
	 */
	get size(): number {
		return this.players.size;
	}

	/**
	 * Check if debug is enabled
	 */
	get debugEnabled(): boolean {
		return this.B_debug;
	}

	/**
	 * Get manager statistics
	 *
	 * @returns {PlayerStats} Statistics about players
	 */
	getStats(): PlayerStats {
		return this.monitoring.getSnapshot();
	}

	/**
	 * Broadcast an action to all players
	 *
	 * @param {string} action - Action to perform
	 * @param {...any[]} args - Arguments for the action
	 * @example
	 * manager.broadcast("setVolume", 50);
	 * manager.broadcast("pause");
	 */
	broadcast(action: string, ...args: any[]): void {
		for (const player of this.players.values()) {
			if (typeof (player as any)[action] === "function") {
				try {
					(player as any)[action](...args);
				} catch (error) {
					this.debug(`Error broadcasting ${action} to ${player.playerId}:`, error);
				}
			}
		}
	}

	/**
	 * Like {@link broadcast} but awaits every return value (for async methods such as `play`).
	 * Uses `Promise.allSettled` — failures are captured per guild, not thrown as a whole.
	 */
	async broadcastAsync(action: string, ...args: any[]): Promise<PromiseSettledResult<unknown>[]> {
		const pending: Promise<unknown>[] = [];
		for (const player of this.players.values()) {
			const fn = (player as any)[action];
			if (typeof fn !== "function") continue;
			try {
				pending.push(Promise.resolve(fn.apply(player, args)));
			} catch (error) {
				pending.push(Promise.reject(error));
			}
		}
		return Promise.allSettled(pending);
	}

	/**
	 * Broadcast a player method only to the given guild ids (players must already exist).
	 */
	broadcastGuilds(guildIds: readonly string[], action: string, ...args: any[]): void {
		const wanted = new Set(guildIds);
		for (const player of this.players.values()) {
			if (!wanted.has(player.playerId)) continue;
			if (typeof (player as any)[action] === "function") {
				try {
					(player as any)[action](...args);
				} catch (error) {
					this.debug(`Error broadcasting ${action} to ${player.playerId}:`, error);
				}
			}
		}
	}

	/**
	 * Global {@link TrackMiddleware} configured on this manager (applied before per-player middleware).
	 */
	getTrackMiddlewareChain(): TrackMiddleware[] {
		return [...this.trackMiddlewareFromOptions];
	}

	/**
	 * Mirror playback from one leader guild to multiple follower guilds.
	 *
	 * Followers directly subscribe to the leader player's audio pipeline,
	 * allowing multiple guilds to hear the same audio stream with extremely
	 * low CPU and bandwidth usage.
	 *
	 * Unlike traditional mirroring, followers do not create independent streams.
	 * Instead, their voice connections subscribe directly to the leader player's
	 * {@link audioPlayer}.
	 *
	 * ## Features
	 * - Shared playback pipeline
	 * - Followers may join at different times
	 * - Real-time track synchronization
	 * - Optional volume synchronization
	 * - Automatic cleanup on destroy
	 * - Low CPU / bandwidth usage
	 *
	 * ## Lifecycle
	 * - Destroying the leader automatically unsubscribes all followers.
	 * - Destroying a follower only removes that follower.
	 * - Followers may manually unsubscribe using {@link Player.unsubscribeForward}.
	 *
	 * ## Requirements
	 * - All guilds must already have active players.
	 * - Every follower must already be connected to a voice channel.
	 * - The leader only needs an AudioPlayer (it may be a WebAudio-only player).
	 *
	 * Subscription is asynchronous; failures are reported through the manager debug log.
	 * Calling the returned cleanup also cancels subscriptions that have not finished yet.
	 *
	 * @param {PlaybackMirrorOptions} options Playback mirror configuration.
	 *
	 * @returns {() => void} Cleanup function that unsubscribes all followers.
	 *
	 * @example
	 * const stopMirror = manager.subscribeForwardMirror({
	 *   leaderGuildId: "123",
	 *   followerGuildIds: ["456", "789"],
	 *   mirrorUserId: client.user.id,
	 *   syncVolume: true,
	 * });
	 *
	 * // later
	 * stopMirror();
	 */

	subscribeForwardMirror(options: PlaybackMirrorOptions): () => void {
		const leader = this.get(options.leaderGuildId);

		if (!leader) {
			throw new Error(`subscribeForwardMirror: no player for leader guild ${options.leaderGuildId}`);
		}
		if (!leader.audioPlayer) {
			throw new Error(`Leader player ${options.leaderGuildId} has no AudioPlayer`);
		}
		const followers = [...new Set(options.followerGuildIds)].filter((id) => id !== options.leaderGuildId);
		let stopped = false;

		for (const gid of followers) {
			const fp = this.get(gid);

			if (!fp) {
				this.debug(`Playback mirror: no player for follower guild ${gid}`);
				continue;
			}

			if (!fp.connection) {
				this.debug(`Playback mirror: follower ${gid} not connected to voice channel`);
				continue;
			}

			void fp
				.subscribeTo(leader, {
					forwardMode: options.forwardMode,
				})
				.then((subscribed) => {
					if (!subscribed) this.debug(`Playback mirror: follower ${gid} could not subscribe to ${options.leaderGuildId}`);
					// Cleanup ran while the subscription was still in flight: undo it now.
					else if (stopped) fp.unsubscribeForward();
				})
				.catch((error) => this.debug(`Playback mirror: follower ${gid} subscribe failed: ${error?.message ?? error}`));
		}

		return () => {
			stopped = true;
			for (const gid of followers) {
				const fp = this.get(gid);

				try {
					fp?.unsubscribeForward();
				} catch {}
			}
		};
	}

	/**
	 * Destroy a specific player or all players / manager when called without arguments.
	 */
	public async destroy(playerId?: string | { id: string }): Promise<void> {
		if (!playerId) {
			return this.dispose();
		}
		const resolvedId = this.resolveGuildId(playerId);
		const player = this.players.get(resolvedId) ?? this.playersByRoutingId.get(resolvedId);

		if (!player) {
			// create() still running: let it finish, then destroy what it produced.
			const creating = this.pendingPlayers.get(resolvedId);
			if (!creating) return;
			const createdPlayer = await creating.catch(() => null);
			return createdPlayer ? this.destroy(resolvedId) : undefined;
		}

		this.players.delete(player.playerId);
		this.playersByRoutingId.delete(player.routingPlayerId);
		return this.runTeardown(player.routingPlayerId, player);
	}

	/** Starts {@link teardownPlayer} and tracks it until it settles. */
	private runTeardown(playerId: string, player: Player | null): Promise<void> {
		const teardown = this.teardownPlayer(playerId, player);
		this.pendingTeardowns.add(teardown);
		void teardown.finally(() => this.pendingTeardowns.delete(teardown)).catch(() => undefined);
		return teardown;
	}

	/**
	 * Called by {@link Player.destroy}: takes over the teardown so it always runs in the manager's
	 * order. Returns false when this manager does not track `player` (nothing was started).
	 *
	 *
	 * @internal
	 */
	public requestDestroy(player: Player): boolean {
		if (this.players.get(player.playerId) !== player) return false;
		void this.destroy(player.playerId).catch((error) => this.debug(`Error destroying player ${player.playerId}:`, error));
		return true;
	}

	/**
	 * The one teardown path for a player (destroy, delete, cleanup, dispose):
	 *
	 *   1. release forward links   (needs the forward/connection controllers still attached)
	 *   2. Player.abortWorkflow()  (pending play()/actions)
	 *   3. release per-player resources (stream/plugin/extension managers)
	 *   4. detach shared controllers (orchestrator + lifecycle first, connection last)
	 *   5. Player.completeDestroy() -> bus "destroyed" + subscription cleanup
	 *
	 * Steps 1-3 and the start of 4 run synchronously, so `players.has()` / `player.destroyed` are
	 * already up to date when the caller gets the promise back.
	 */
	private async teardownPlayer(playerId: string, player: Player | null): Promise<void> {
		// Stop this playerId's heartbeat first: whether teardown was requested explicitly or by
		// the registry itself (unreachable ping), nothing should keep pinging a player mid-teardown.
		this.controllerRegistry.unregister(playerId);
		try {
			// `player` is null only when creation failed before the Player existed.
			if (player) {
				this.releaseForwardLinks(playerId, player);
				player.abortWorkflow();

				for (const ext of this.extensions) {
					if (ext && typeof ext === "object" && ext.player === player) {
						ext.player = null;
					}
				}
			}

			await this.detachControllers(playerId);
		} finally {
			// Bus disposal is last, and must happen even if a detach failed.
			try {
				player?.completeDestroy(true);
			} catch (error) {
				this.debug(`Error destroying player ${playerId}:`, error);
			} finally {
				this.bus.disposePlayer(playerId);
			}
			// Observes the final "destroyed" event, so it goes after completeDestroy().
			try {
				this.controllers.eventBridge?.detach(playerId);
			} catch (error) {
				this.debug(`Error detaching eventBridge for ${playerId}:`, error);
			}
			PlayerDataRegistry.for(this.bus).disposePlayer(playerId);
		}
	}

	/**
	 * Detaches every shared controller from `playerId`. Order matters now that the bus is disposed
	 * afterwards: per-player bus subscriptions (orchestrator: TRACK_END/queueChanged,
	 * lifecycle: queueChanged/...) go first so nothing reacts to the state being released below;
	 * connection goes last (forward/TTS release their audio player through it).
	 *
	 * Synchronous detaches run back-to-back in one tick; only the async ones (orchestrator,
	 * connection) are awaited. A failing detach is logged and never skips the rest.
	 */
	private async detachControllers(playerId: string): Promise<void> {
		const c = this.controllers;
		const pending: Promise<void>[] = [];
		const run = (name: string, detach: (() => void | Promise<void>) | undefined): void => {
			if (!detach) return;
			try {
				const result = detach();
				if (result && typeof (result as Promise<void>).then === "function") {
					pending.push((result as Promise<void>).catch((error) => this.debug(`Error detaching ${name} for ${playerId}:`, error)));
				}
			} catch (error) {
				this.debug(`Error detaching ${name} for ${playerId}:`, error);
			}
		};

		run("orchestrator", () => c.orchestrator.detach(playerId));
		run("lifecycle", c.lifecycle && (() => c.lifecycle!.detach(playerId)));

		run("preload", () => c.preload.detach(playerId));
		run("preloadManager", () => c.preloadManager.detach(playerId));
		run("playback", () => c.playback.detach(playerId));
		run("trackLoader", () => c.trackLoader.detach(playerId));
		run("trackResolver", () => c.trackResolver.detach(playerId));

		run("queue", c.queue && (() => c.queue!.detach(playerId)));
		run("volume", c.volume && (() => c.volume!.detach(playerId)));
		run("filter", c.filter && (() => c.filter!.detach(playerId)));
		run("transition", c.transition && (() => c.transition!.detach(playerId)));
		run("antiStuck", c.antiStuck && (() => c.antiStuck!.detach(playerId)));
		run("stream", c.stream && (() => c.stream!.detach(playerId)));
		run("save", c.save && (() => c.save!.detach(playerId)));
		run("tts", c.tts && (() => c.tts!.detach(playerId)));
		run("search", c.search && (() => c.search!.detach(playerId)));
		run("forward", c.forward && (() => c.forward!.detach(playerId)));
		run("resourceRefresh", c.resourceRefresh && (() => c.resourceRefresh!.detach(playerId)));
		run("session", c.session && (() => c.session!.detach(playerId)));
		run("plugin", c.plugin && (() => c.plugin!.detach(playerId)));
		run("extension", c.extension && (() => c.extension!.detach(playerId)));

		run("connection", () => c.connection.detach(playerId));

		await Promise.all(pending);
	}

	/**
	 * Unlinks `player` from its forward leader/followers. Runs before any controller detaches:
	 * it talks to the forward and connection controllers of this and of the other players.
	 */
	private releaseForwardLinks(playerId: string, player: Player): void {
		try {
			const followers = [...player.forwardFollowers];
			if (followers.length > 0) {
				this.debug(`Leader ${playerId} destroyed, cleaning up ${followers.length} followers`);
				for (const follower of followers) {
					try {
						if (typeof follower === "string") {
							const followerPlayer = this.get(follower) ?? this.playersByRoutingId.get(follower);
							followerPlayer?.unsubscribeForward("Leader destroyed");
						} else if (follower && typeof follower.unsubscribeForward === "function") {
							follower.unsubscribeForward("Leader destroyed");
						}
					} catch (err) {
						this.debug(`Failed to unsubscribe follower:`, err);
					}
				}
			}

			// If this player is a follower, unsubscribe from its leader
			if (player.playbackMode === PlaybackMode.FORWARD && player.forwardLeader) {
				this.debug(`Follower ${playerId} destroyed, unsubscribing from leader`);
				player.unsubscribeForward("Follower destroyed");
			}
		} catch (err) {
			this.debug(`Failed to release forward links for ${playerId}:`, err);
		}
	}

	public async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;

		// Stop cleanup intervals
		if (this.cleanupInterval) {
			clearInterval(this.cleanupInterval);
			this.cleanupInterval = null;
		}

		// Stops every remaining "runtime.ping" heartbeat timer outright (teardownPlayer will also
		// unregister each one individually below, but clear() guarantees none survive even if a
		// teardown throws before reaching its own unregister call).
		this.controllerRegistry.clear();

		if (this.statsInterval) {
			clearInterval(this.statsInterval);
			this.statsInterval = null;
		}

		for (const ext of this.extensions) {
			if (ext && typeof ext === "object" && "player" in ext) {
				ext.player = null;
			}
		}

		// A create() still running sees `disposed`, rolls back what it attached and rejects. Wait for
		// it so no controller state is attached after the players below have been torn down.
		await Promise.allSettled([...this.pendingPlayers.values()]);

		const playerEntries = [...this.players.entries()];
		this.players.clear();
		this.playersByRoutingId.clear();

		for (const [, player] of playerEntries) {
			this.runTeardown(player.routingPlayerId, player).catch((err) =>
				this.debug(`Error destroying player ${player.playerId}:`, err),
			);
		}
		// Includes teardowns started earlier by destroy(playerId)/player.destroy(): none may still be
		// running when the shared controllers and the Bus are disposed below.
		await Promise.allSettled([...this.pendingTeardowns]);

		this.controllers.search?.detach(MANAGER_SEARCH_ID);
		this.searchCache.clear();
		this.cache.clear();

		await this.disposeSharedControllers();
		this.bus.dispose();

		this.removeAllListeners();
		this.debug(`PlayerManager disposed`);
	}

	/**
	 * Disposes the shared controllers one after another, awaiting the async ones (orchestrator,
	 * connection) so nothing is still cleaning up when the Bus is disposed. A failing dispose is
	 * logged and never keeps the Bus (or the remaining controllers) from being disposed.
	 */
	private async disposeSharedControllers(): Promise<void> {
		const c = this.controllers;
		const steps: Array<[string, () => void | Promise<void>]> = [
			["orchestrator", () => c.orchestrator.dispose()],
			["preload", () => c.preload.dispose()],
			["preloadManager", () => c.preloadManager.dispose()],
			["playback", () => c.playback.dispose()],
			["connection", () => c.connection.dispose()],
			["trackLoader", () => c.trackLoader.dispose()],
			["trackResolver", () => c.trackResolver.dispose()],
			["plugin", () => c.plugin?.dispose()],
		];
		for (const [name, dispose] of steps) {
			try {
				await dispose();
			} catch (error) {
				this.debug(`Error disposing ${name} controller:`, error);
			}
		}
	}

	/**
	 * Search through the shared SearchController without creating a Player or attaching
	 * playback/voice controller state.
	 *
	 * @param {string} query
	 * @param {TrackRequester} requestedBy
	 * @returns {Promise<SearchResult>}
	 */
	async search(query: string, requestedBy: TrackRequester): Promise<SearchResult> {
		this.assertNotDisposed();
		this.debug(`Search called with query: ${query}, requestedBy: ${getRequesterId(requestedBy) ?? "Unknown"}`);

		const cached = this.getCachedSearch(query);
		if (cached) {
			return withTrackRequester(cached, requestedBy);
		}

		try {
			const result = await this.bus.dispatch(MANAGER_SEARCH_ID, PLAYER_RPC.search, { query, requestedBy });

			this.debug(`Search returned ${result.tracks.length} tracks (score: ${result.score?.score ?? "unknown"}%)`);

			if (result.score) {
				this.debug(`Search evaluation - ${result.score.reason}`);
			}

			this.setCachedSearch(query, result);

			return withTrackRequester(result, requestedBy);
		} catch (error) {
			this.debug(`Search error:`, error);
			throw error as Error;
		}
	}

	/**
	 * Resolves a playable stream for `track` through the manager's plugins without needing a player.
	 * The caller owns the returned stream and must destroy it. Used by `@ziplayer/net` stream providers.
	 */
	async resolveStream(track: Track, options?: { fresh?: boolean }): Promise<StreamInfo | null> {
		this.assertNotDisposed();
		const pluginManager = this.controllers.plugin?.getSharedManager();
		if (!pluginManager) throw new Error("PluginController is unavailable");
		const info = await pluginManager.getStream(track, { fresh: options?.fresh });
		return info ? normalizeStreamInfo(track, info) : null;
	}

	/**
	 * Clear search cache
	 */
	clearSearchCache(): void {
		const size = this.searchCache.size;
		this.searchCache.clear();
		this.debug(`Cleared ${size} search cache entries`);
	}

	/**
	 * Register a plugin after initialization
	 *
	 * @param {SourcePlugin} plugin - Plugin to register
	 */
	registerPlugin(plugin: SourcePlugin): void {
		const pluginController = this.controllers.plugin;
		if (!pluginController) throw new Error("PluginController is unavailable");
		pluginController.registerSharedPlugin(plugin);
		this.debug(`Registered plugin: ${plugin.name}`);
	}

	/**
	 * Unregister a plugin
	 *
	 * @param {string} name - Plugin name to unregister
	 * @returns {boolean} True if plugin was unregistered
	 */
	unregisterPlugin(name: string): boolean {
		const pluginController = this.controllers.plugin;
		if (!pluginController?.unregisterSharedPlugin(name)) return false;
		this.debug(`Unregistered plugin: ${name}`);

		return true;
	}

	/**
	 * Get all registered plugins
	 */
	getPlugins(): SourcePlugin[] {
		return this.controllers.plugin?.getPlugins() ?? [];
	}

	/**
	 * Register an extension after initialization
	 *
	 * @param {BaseExtension} extension - Extension to register
	 */
	async registerExtension(extension: BaseExtension): Promise<void> {
		this.extensions.push(extension);
		this.debug(`Registered extension: ${extension.name}`);

		// Register extension with all existing players
		await Promise.all([...this.players.values()].map((player) => player.attachExtension(extension)));
	}

	/**
	 * Get manager configuration
	 */
	getConfig(): object {
		return {
			extractorTimeout: this.extractorTimeout,
			autoCleanup: this.autoCleanup,
			cleanupTimeout: this.cleanupTimeout,
			enableSearchCache: this.enableSearchCache,
			pluginsCount: this.controllers.plugin?.getPlugins().length ?? 0,
			extensionsCount: this.extensions.length,
			playersCount: this.players.size,
		};
	}
}
