import { EventEmitter } from "events";
import type { Stream } from "stream";
import type { VoiceConnection, PlayerSubscription } from "@discordjs/voice";
import { WebAudioConnection } from "../output/WebAudioConnection";
import type { PlayerManager } from "./PlayerManager";
import type {
	PlayerOptions,
	StreamInfo,
	Track,
	VoiceChannel,
	SearchResult,
	ProgressBarOptions,
	TrackLoadResult,
	SaveOptions,
	SaveVideoOptions,
	SearchDebugResult,
	LoopMode,
	PlayerSession,
	PlayOptions,
	SearchOptions,
	PlayResult,
	TrackRequester,
	PlaybackSessionSnapshot,
} from "../types";
import { PlaybackMode } from "../types";
import type { FilterEngine } from "../controller/FilterController";
import {
	Bus,
	createPlayerRequestId,
	type PlayerAction as PlayerActionMessage,
	type PlayerEvent,
	type PlayerEventType,
	type PlayerQuery,
	type PlayerQueryMap,
} from "./Bus";
import { PlayerAction } from "./PlayerAction";
import type { BasePlugin } from "../plugins/BasePlugin";
import type { BaseExtension } from "../extensions/BaseExtension";
import type { AudioResource, AudioPlayer } from "@discordjs/voice";
import type { PlaybackSession } from "./PlaybackSession";
import { BUS_CHANNEL, BUS_EVENT, BUS_REQUEST, CONTROLLER_RPC, PLAYER_ACTION, PLAYER_RPC } from "./BusContract";
import { PlayerData, PlayerDataRegistry } from "./PlayerDataRegistry";
import { PREDEFINED_FILTERS, type AudioFilter } from "../types";
import type { PlayerQueue } from "../controller/QueueController";
import { isAbortError } from "../utils/errors";

export interface PlayerWebAudioRegistration {
	readonly id: string;
	readonly name: string;
	disconnect(): Promise<boolean>;
}

export function assertVoiceChannel(channel: VoiceChannel): asserts channel is VoiceChannel {
	if (
		!channel ||
		typeof channel !== "object" ||
		!("type" in channel) ||
		((channel as any).type !== 2 && (channel as any).type !== "GuildVoice")
	) {
		throw new TypeError("play({ voiceChannel }) requires a Guild VoiceChannel");
	}
}

function isRequester(value: unknown): value is TrackRequester {
	return (typeof value === "string" && Boolean(value.trim())) || (value !== null && typeof value === "object");
}

function isSearchOptions(value: TrackRequester | undefined): value is SearchOptions {
	return !!value && typeof value === "object" && ("requestedBy" in value || "plugin" in value || "signal" in value);
}

function normalizeTrackMetadata(resource: AudioResource, metadata: unknown, requestedBy?: TrackRequester): Track {
	const raw = metadata && typeof metadata === "object" ? (metadata as Record<string, any>) : {};
	const fallbackId = `resource-${Date.now()}`;
	const id = typeof raw.id === "string" && raw.id.trim() ? raw.id : fallbackId;
	const title = typeof raw.title === "string" && raw.title.trim() ? raw.title : "Direct Audio Resource";
	const url = typeof raw.url === "string" ? raw.url : "";
	const rawDuration = Number(raw.duration);
	const duration = Number.isFinite(rawDuration) ? rawDuration : Number((resource as any)?.playbackDuration ?? 0);
	const normalizedRequestedBy =
		isRequester(raw.requestedBy) ? raw.requestedBy
		: isRequester(requestedBy) ? requestedBy
		: "resource";
	const source = typeof raw.source === "string" && raw.source.trim() ? raw.source : "resource";

	return {
		...raw,
		id,
		title,
		url,
		duration: Number.isFinite(duration) ? duration : 0,
		requestedBy: normalizedRequestedBy,
		source,
		metadata: { ...raw },
	};
}

export class Player extends EventEmitter {
	public readonly bus: Bus;
	public readonly actionExecutor: PlayerAction;
	/** Public player-scoped data Map shared with controller runtime state. */
	public readonly data: Map<string, unknown>;
	private currentPlayerId: string;
	/** @internal Stable Bus/controller routing key; playerId is the mutable public identifier. */
	public readonly routingPlayerId: string;
	public readonly manager?: PlayerManager;
	public readonly options: PlayerOptions;
	public userdata?: Record<string, any>;
	public _lastActivity = Date.now();
	public destroyed = false;
	private disposed = false;
	private playOperation: Promise<boolean> = Promise.resolve(false);
	private playGeneration = 0;
	private playAbortController: AbortController | null = null;
	private readonly busUnsubscribers: Array<() => void> = [];
	private queueFacade: PlayerQueue | null = null;
	private filterFacade: FilterEngine | null = null;

	public constructor(
		playerId: string,
		bus: Bus,
		options: PlayerOptions = {},
		manager?: PlayerManager,
		playerData?: Map<string, unknown>,
	) {
		super();
		this.currentPlayerId = playerId;
		this.routingPlayerId = playerId;
		this.bus = bus;
		this.data = PlayerDataRegistry.for(this.bus).attach(this.routingPlayerId, playerData ?? new PlayerData());
		this.options = {
			leaveOnEnd: true,
			leaveOnEmpty: true,
			pauseOnEmpty: false,
			leaveTimeout: 100000,
			volume: 100,
			quality: "high",
			extractorTimeout: 50000,
			selfDeaf: true,
			selfMute: false,
			...options,
			tts: { createPlayer: false, interrupt: true, volume: 100, maxTimeTts: 60_000, ...(options.tts || {}) },
		};
		this.manager = manager;
		this.userdata = this.options.userdata;
		this.actionExecutor = new PlayerAction(this.bus, this.routingPlayerId);
		this.attachBusListeners();
		this.bus.publish(this.playerId, BUS_EVENT.initialized);
		this.bus.publish(this.playerId, BUS_EVENT.ready);
	}

	private attachBusListeners(): void {
		const isForMe = (playerId?: string) => playerId === this.routingPlayerId || playerId === this.currentPlayerId;
		const onEvent = (payload: { playerId: string; event: PlayerEvent }) => {
			if (!isForMe(payload?.playerId)) return;
			this._lastActivity = Date.now();
		};
		const onRejected = (payload: { playerId: string; type: string; reason: string; error: Error }) => {
			if (!isForMe(payload?.playerId)) return;
			this.debug(`[Player:${this.playerId}] Bus rejected "${payload.type}" (${payload.reason}): ${payload.error?.message}`);
		};
		this.bus.on(BUS_CHANNEL.event, onEvent);
		this.bus.on(BUS_CHANNEL.rejected, onRejected);
		this.busUnsubscribers.push(
			() => this.bus.off(BUS_CHANNEL.event, onEvent),
			() => this.bus.off(BUS_CHANNEL.rejected, onRejected),
		);
	}

	private readRegistry<T>(namespace: string): T | undefined {
		return PlayerDataRegistry.for(this.bus).getNamespaceValue<T>(this.routingPlayerId, `@ziplayer/${namespace}`);
	}

	private readRegistryFor<T>(playerId: string, namespace: string): T | undefined {
		const routingId = this.bus.resolvePlayerId(playerId);
		return PlayerDataRegistry.for(this.bus).getNamespaceValue<T>(routingId, `@ziplayer/${namespace}`);
	}

	public get playerId(): string {
		return this.currentPlayerId;
	}

	public get id(): string {
		return this.playerId;
	}

	public changePlayerId(newPlayerId: string | { id: string }): this {
		if (this.destroyed) throw new Error("Cannot change playerId on a destroyed player.");
		if (!this.manager) throw new Error("Cannot change playerId on a Player without a PlayerManager");
		this.manager.changePlayerId(this.playerId, newPlayerId);
		return this;
	}

	/** @internal */
	public updatePlayerId(newPlayerId: string): void {
		this.currentPlayerId = newPlayerId;
	}

	public debug(message?: any, ...optionalParams: any[]): void {
		const manager = this.manager;
		if (manager && (manager.listenerCount("debug") > 0 || manager.debugEnabled)) {
			manager.emit("debug", message, ...optionalParams);
		}
	}
	public get guildId(): string {
		this.debug("Player.guildId is deprecated soon, use Player.id instead");
		return this.playerId;
	}
	public get currentTrack(): Track | null {
		return this.readRegistry<{ currentTrack: Track | null }>("controller.queue.states")?.currentTrack ?? null;
	}
	public get audioPlayer(): AudioPlayer | null {
		return this.readRegistry<{ audioPlayer: AudioPlayer | null }>("controller.playback.slots")?.audioPlayer ?? null;
	}
	public get currentResource(): AudioResource | null {
		const slot = this.readRegistry<{ activeSession?: PlaybackSession | null; activeResource?: AudioResource | null }>(
			"controller.playback.slots",
		);
		return slot?.activeSession?.resource ?? slot?.activeResource ?? null;
	}
	public get connection(): VoiceConnection | null {
		return this.readRegistry<{ connection: VoiceConnection | null }>("controller.connection.slots")?.connection ?? null;
	}
	public get connections(): Array<VoiceConnection | WebAudioConnection> {
		const slot = this.readRegistry<{
			connection: VoiceConnection | null;
			webAudioOutputs: Map<string, { connection: WebAudioConnection; name: string }>;
		}>("controller.connection.slots");
		if (!slot) return [];
		return [
			...(slot.connection ? [slot.connection] : []),
			...Array.from(slot.webAudioOutputs.values(), (entry) => entry.connection),
		];
	}
	public get hasOutput(): boolean {
		const slot = this.readRegistry<{
			connection: VoiceConnection | null;
			webAudioOutputs: Map<string, { connection: WebAudioConnection; name: string }>;
		}>("controller.connection.slots");
		return Boolean(slot?.connection || (slot?.webAudioOutputs.size ?? 0) > 0);
	}
	public get playbackMode(): PlaybackMode {
		return this.readRegistry<{ mode: PlaybackMode }>("controller.forward.states")?.mode ?? PlaybackMode.NATIVE;
	}
	public get forwardLeader(): any {
		const leaderId = this.readRegistry<{ leaderId?: string }>("controller.forward.states")?.leaderId;
		return leaderId ? { guildId: leaderId, playerId: leaderId } : null;
	}
	public get forwardFollowers(): ReadonlySet<any> {
		return this.readRegistry<{ followers: Set<string> }>("controller.forward.states")?.followers ?? new Set();
	}
	private createQueueFacade(): PlayerQueue {
		const state = () => {
			const s = this.readRegistry<any>("controller.queue.states");
			if (!s) throw new Error(`Queue is not available for player "${this.playerId}" (destroyed or not attached)`);
			return s;
		};
		const rpcSync = <TReq, TRes>(type: any, req: TReq): TRes => this.bus.requestRpcSync<TReq, TRes>(this.playerId, type, req);
		const facade: any = {
			get tracks() {
				return state().tracks;
			},
			get history() {
				return state().history;
			},
			get currentTrack() {
				return state().currentTrack;
			},
			get willNext() {
				return state().willNext;
			},
			get related() {
				return state().related;
			},
			get loopMode() {
				return state().loopMode;
			},
			get nextTrack() {
				return state().nextTrack;
			},
			get current() {
				return state().current;
			},
			get previousTracks() {
				return state().previousTracks;
			},
			get previousTracksCount() {
				return state().previousTracksCount;
			},
			get tracksList() {
				return state().tracksList;
			},
			get relatedTracks() {
				return state().relatedTracks;
			},
			get size() {
				return state().size;
			},
			get isEmpty() {
				return state().isEmpty;
			},
			get lastTrack() {
				return state().lastTrack;
			},
			add: (track: Track) => rpcSync(PLAYER_RPC.queueAdd, { track }),
			addMultiple: (tracks: Track[]) => rpcSync(PLAYER_RPC.queueAddMultiple, { tracks }),
			insert: (track: Track, index?: number) => {
				const s = state();
				if (index === undefined) return rpcSync(PLAYER_RPC.queueAdd, { track });
				return s.insert(track, index);
			},
			insertMultiple: (tracks: Track[], index?: number) => state().insertMultiple(tracks, index),
			remove: (index: number) => rpcSync(PLAYER_RPC.queueRemove, { index }),
			removeMultiple: (indices: number[]) => rpcSync(PLAYER_RPC.queueRemoveMultiple, { indices }),
			removeWhere: (predicate: (track: Track, index: number) => boolean) => rpcSync(PLAYER_RPC.queueRemoveWhere, { predicate }),
			next: (ignoreLoop = false) => state().next(ignoreLoop),
			restoreNext: (previousCurrent: Track | null, nextTrack: Track | null) =>
				rpcSync(PLAYER_RPC.queueRestoreNext, { previousCurrent, nextTrack }),
			previous: () => rpcSync(PLAYER_RPC.queuePrevious, undefined),
			jumpToHistory: (stepsBack: number) => state().jumpToHistory(stepsBack),
			setLoop: (mode: LoopMode | number) => rpcSync(PLAYER_RPC.queueLoop, { mode }),
			loop: (mode?: LoopMode | number) => (mode === undefined ? state().loopMode : rpcSync(PLAYER_RPC.queueLoop, { mode })),
			isLooping: () => state().isLooping(),
			getLoopMode: () => state().getLoopMode(),
			setAutoPlay: (enabled: boolean) => rpcSync(PLAYER_RPC.queueAutoPlay, { enabled }),
			autoPlay: (enabled?: boolean) =>
				enabled === undefined ? state().autoPlay() : rpcSync(PLAYER_RPC.queueAutoPlay, { enabled }),
			shuffle: () => rpcSync(PLAYER_RPC.queueShuffle, undefined),
			move: (fromIndex: number, toIndex: number) => rpcSync(PLAYER_RPC.queueMove, { fromIndex, toIndex }),
			swap: (indexA: number, indexB: number) => rpcSync(PLAYER_RPC.queueSwap, { indexA, indexB }),
			clear: () => rpcSync(PLAYER_RPC.queueClear, undefined),
			clearHistory: () => rpcSync(PLAYER_RPC.queueClearHistory, undefined),
			reset: () => rpcSync(PLAYER_RPC.queueReset, undefined),
			snapshot: () => state().snapshot(),
			getTracks: () => state().getTracks(),
			getTrack: (index: number) => state().getTrack(index),
			findTracks: (predicate: (track: Track) => boolean) => state().findTracks(predicate),
			indexOf: (identifier: string | Track) => state().indexOf(identifier),
			has: (identifier: string | Track) => state().has(identifier),
			setCurrent: (track: Track | null) => rpcSync(PLAYER_RPC.queueSetCurrent, { track }),
			setCurrentTrack: (track: Track | null) => rpcSync(PLAYER_RPC.queueSetCurrent, { track }),
			setWillNext: (track: Track | null) => rpcSync(PLAYER_RPC.queueWillNext, { track }),
			clearWillNext: () => rpcSync(PLAYER_RPC.queueWillNext, { track: null }),
			willNextTrack: (track?: Track) => (track !== undefined ? rpcSync(PLAYER_RPC.queueWillNext, { track }) : state().willNext),
			setRelated: (tracks: Track[]) => state().setRelated(tracks),
			relatedTracksState: (tracks?: Track[]) => state().relatedTracksState(tracks),
			toJSON: () => rpcSync(PLAYER_RPC.queueSerialize, undefined),
			fromJSON: (value: any) => rpcSync(PLAYER_RPC.queueRestore, { state: value }),
		};
		return facade as PlayerQueue;
	}

	private createFilterFacade(): FilterEngine {
		const engine = () => {
			const e = this.readRegistry<FilterEngine>("controller.filter.engines");
			if (!e) throw new Error(`Filter engine is not available for player "${this.playerId}" (destroyed or not attached)`);
			return e;
		};
		const facade: any = {
			get StreamType() {
				return engine().StreamType;
			},
			get lastFilteredStreamValue() {
				return engine().lastFilteredStreamValue;
			},
			getFilterString: () => engine().getFilterString(),
			getActiveFilters: () => engine().getActiveFilters(),
			hasFilter: (filterName: string) => engine().hasFilter(filterName),
			getAvailableFilters: () => Object.values(PREDEFINED_FILTERS),
			getFiltersByCategory: (category: string) =>
				Object.values(PREDEFINED_FILTERS).filter((filter) => filter.category === category),
			applyFilter: (filter?: string | AudioFilter) =>
				filter ? this.bus.requestRpc(this.playerId, PLAYER_RPC.filterApply, { filter }) : Promise.resolve(false),
			applyFilters: (filters: (string | AudioFilter)[]) =>
				this.bus.requestRpc(this.playerId, PLAYER_RPC.filterApplyMany, { filters }),
			removeFilter: (filterName: string) => this.bus.requestRpc(this.playerId, PLAYER_RPC.filterRemove, { filterName }),
			clearAll: () => this.bus.requestRpc(this.playerId, PLAYER_RPC.filterClear, undefined),
			clearFilters: () => this.bus.requestRpc(this.playerId, PLAYER_RPC.filterClear, undefined),
		};
		return facade as FilterEngine;
	}

	/**
	 * Queue of this player (add / insert / remove / move / swap / shuffle / loop / history ...).
	 *
	 * Reads directly from `PlayerDataRegistry` and dispatches mutations through the Bus.
	 * Throws once the player has been destroyed (its queue state is released).
	 */
	public get queue(): PlayerQueue {
		if (!this.readRegistry("controller.queue.states")) {
			throw new Error(`Queue is not available for player "${this.playerId}" (destroyed or not attached)`);
		}
		this.queueFacade ??= this.createQueueFacade();
		return this.queueFacade;
	}
	public get filter(): FilterEngine {
		if (!this.readRegistry("controller.filter.engines")) {
			throw new Error(`Filter engine is not available for player "${this.playerId}" (destroyed or not attached)`);
		}
		this.filterFacade ??= this.createFilterFacade();
		return this.filterFacade;
	}
	public get queueSize(): number {
		return this.readRegistry<{ tracks: Track[] }>("controller.queue.states")?.tracks.length ?? 0;
	}
	public get isPlaying(): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) return this.forwardLeader?.isPlaying ?? false;
		if (this.playbackMode === PlaybackMode.REMOTE) return this.currentTrack !== null && !this.isPaused;
		return this.audioPlayer?.state?.status === "playing";
	}
	public get isPaused(): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) return this.forwardLeader?.isPaused ?? false;
		if (this.playbackMode === PlaybackMode.REMOTE) {
			return this.readRegistry<{ remotePaused: boolean }>("controller.stream.states")?.remotePaused ?? false;
		}
		return this.audioPlayer?.state?.status === "paused";
	}
	public get isLive(): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) return this.forwardLeader?.isLive ?? false;
		return Boolean(this.currentTrack?.isLive);
	}
	public get isIdle(): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) return this.forwardLeader?.isIdle ?? true;
		if (this.playbackMode === PlaybackMode.REMOTE) return this.currentTrack === null;
		return (this.audioPlayer?.state?.status ?? "idle") === "idle";
	}
	public get isBuffering(): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) return this.forwardLeader?.isBuffering ?? false;
		return this.audioPlayer?.state?.status === "buffering";
	}
	public get volume(): number {
		return this.readRegistry<{ volume: number }>("controller.volume.states")?.volume ?? 100;
	}
	public set volume(value: number) {
		this.bus.requestRpcSync<{ value: number }, number>(this.playerId, PLAYER_RPC.volumeSet, { value });
	}
	public get previousTrack(): Track | null {
		return this.readRegistry<{ history: Track[] }>("controller.queue.states")?.history.at(-1) ?? null;
	}
	public get upcomingTracks(): Track[] {
		return this.readRegistry<{ snapshot: () => Track[] }>("controller.queue.states")?.snapshot() ?? [];
	}
	public get previousTracks(): Track[] {
		return this.readRegistry<{ previousTracks: Track[] }>("controller.queue.states")?.previousTracks ?? [];
	}
	public get availablePlugins(): string[] {
		return (this.readRegistry<BasePlugin[]>("controller.plugin.list") ?? []).map((plugin) => plugin.name);
	}
	public get pluginNames(): string[] {
		return (this.readRegistry<any[]>("controller.plugin.list") ?? []).map((plugin: any) => plugin.name ?? plugin);
	}
	public get extensionNames(): string[] {
		const mgr = this.readRegistry<{ getAll: () => BaseExtension[] }>("controller.extension.managers");
		return (mgr?.getAll() ?? []).map((ext: any) => ext.name ?? ext);
	}
	public get relatedTracks(): Track[] {
		return this.readRegistry<{ relatedTracks: Track[] }>("controller.queue.states")?.relatedTracks ?? [];
	}
	public search(query: string, optionsOrRequestedBy?: SearchOptions | TrackRequester): Promise<SearchResult> {
		const options =
			typeof optionsOrRequestedBy === "string" ? { requestedBy: optionsOrRequestedBy }
			: isSearchOptions(optionsOrRequestedBy) ? optionsOrRequestedBy
			: { requestedBy: optionsOrRequestedBy };
		return this.bus.requestRpc(
			this.playerId,
			PLAYER_RPC.search,
			{ query, requestedBy: options.requestedBy, plugin: options.plugin },
			{ signal: options.signal },
		);
	}
	public getCachedSearchResult(query: string): Promise<SearchResult | null> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.searchCacheGet, { query });
	}
	public cacheSearchResult(query: string, result: SearchResult): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.searchCacheSet, { query, result });
	}
	public clearExpiredSearchCache(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.searchCachePurge, {});
	}
	public debugSearchQuery(query: string): Promise<SearchDebugResult> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.searchDebug, { query });
	}
	public createRelatedTracks(track?: Track | null): Promise<Track[]> {
		return this.bus.requestRpc(this.playerId, CONTROLLER_RPC.playbackCreateRelatedTracks, { track });
	}
	public connect(
		channel: VoiceChannel,
		options?: { group?: string; selfDeaf?: boolean; selfMute?: boolean; deaf?: boolean; mute?: boolean },
	): Promise<VoiceConnection>;
	public connect(connection: WebAudioConnection, options?: { id?: string; name?: string }): Promise<PlayerWebAudioRegistration>;
	public async connect(
		target: VoiceChannel | WebAudioConnection,
		options?: {
			group?: string;
			selfDeaf?: boolean;
			selfMute?: boolean;
			deaf?: boolean;
			mute?: boolean;
			id?: string;
			name?: string;
		},
	): Promise<VoiceConnection | PlayerWebAudioRegistration> {
		if (
			target &&
			typeof target === "object" &&
			("isWebAudioConnection" in target ||
				(typeof (target as any).prepareAudioPacket === "function" &&
					typeof (target as any).dispatchAudio === "function" &&
					typeof (target as any).attachSocket === "function"))
		) {
			const conn = target as WebAudioConnection;
			const id = options?.id ?? conn.sessionId;
			const name = options?.name ?? `WebAudio (${conn.sessionId})`;
			this.bus.requestRpcSync(this.playerId, PLAYER_RPC.connectionWebAudioRegister, { id, name, connection: conn });
			return {
				id,
				name,
				disconnect: () => this.disconnectWebAudio(id),
			};
		}
		const channel = target as VoiceChannel;
		assertVoiceChannel(channel);
		const request = {
			type: BUS_REQUEST.connectionConnect,
			requestId: createPlayerRequestId(),
			channel,
			options:
				options ?
					{
						group: (options as any).group,
						deaf: (options as any).deaf ?? (options as any).selfDeaf,
						mute: (options as any).mute ?? (options as any).selfMute,
					}
				:	undefined,
		} as const;
		const reply = await (this.bus.request(this.playerId, request as any) as Promise<{ connection: VoiceConnection }>);
		return reply.connection;
	}
	public async disconnectWebAudio(id: string): Promise<boolean> {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.connectionWebAudioDisconnect, { id });
	}
	public getWebAudioSubscribers() {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.connectionWebAudioList, undefined);
	}
	/**
	 * Disconnects the voice connection. With `{ silent: true }` the local connection is destroyed
	 * without leaving the Discord voice channel (used when handing the voice session to another node).
	 */
	public async disconnect(options?: { silent?: boolean }): Promise<void> {
		return this.bus
			.request(this.playerId, {
				type: BUS_REQUEST.connectionDisconnect,
				requestId: createPlayerRequestId(),
				silent: options?.silent === true ? true : undefined,
			})
			.then(() => undefined);
	}

	public async play(
		query: string | Track | SearchResult | AudioResource | null,
		optionsOrRequestedBy?: PlayOptions | TrackRequester,
	): Promise<PlayResult | false> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot play while subscribed to another player. Call unsubscribeForward() first.");
			return false;
		}

		let options: PlayOptions;
		if (!optionsOrRequestedBy) {
			options = {};
		} else if (typeof optionsOrRequestedBy === "string") {
			options = { requestedBy: optionsOrRequestedBy };
		} else if (
			typeof optionsOrRequestedBy === "object" &&
			("voiceChannel" in optionsOrRequestedBy ||
				"plugin" in optionsOrRequestedBy ||
				"signal" in optionsOrRequestedBy ||
				"requestedBy" in optionsOrRequestedBy)
		) {
			options = optionsOrRequestedBy;
		} else {
			options = { requestedBy: optionsOrRequestedBy };
		}

		if (options.signal?.aborted) return false;

		if (options.voiceChannel !== undefined) {
			const connection = this.connection;
			const isReady = connection && (connection.state?.status === "ready" || (connection.state as any)?.status === 0);
			const currentChannelId = (connection as any)?.joinConfig?.channelId;
			if (!isReady || (currentChannelId && currentChannelId !== options.voiceChannel.id)) {
				assertVoiceChannel(options.voiceChannel);
				await this.connect(options.voiceChannel);
			}
		}

		if (options.signal?.aborted) return false;

		const isTTSQuery = (q: unknown): boolean => {
			if (typeof q === "string" && q.trim().toLowerCase().startsWith("tts:")) return true;
			if (q && typeof q === "object") {
				const t = q as Track;
				return Boolean(
					(typeof t.source === "string" && t.source.toLowerCase().includes("tts")) ||
					(typeof t.id === "string" && t.id.toLowerCase().startsWith("tts-")) ||
					(typeof t.url === "string" && t.url.toLowerCase().startsWith("tts://")) ||
					t.metadata?.tts,
				);
			}
			return false;
		};
		const isTTS = isTTSQuery(query);

		const generation = isTTS ? 0 : ++this.playGeneration;
		const controller = new AbortController();
		if (!isTTS) {
			this.playAbortController?.abort();
			this.playAbortController = controller;
		}

		const combinedSignal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

		const reqBy = options.requestedBy;

		const isResource =
			query && typeof query === "object" && ("playStream" in query || ("readable" in query && "playbackDuration" in query));

		const operation = (isTTS ? Promise.resolve() : this.playOperation)
			.catch(() => false as const)
			.then(async () => {
				if (!isTTS && generation !== this.playGeneration) return false;
				if (combinedSignal.aborted) return false;

				if (isResource) {
					const resource = query as AudioResource;
					const track = normalizeTrackMetadata(resource, resource.metadata, reqBy);
					resource.metadata = track;

					if (this.bus.hasRpc(CONTROLLER_RPC.playbackStartResource)) {
						const started = await this.bus.requestRpc<{ resource: AudioResource; track: Track }, boolean>(
							this.playerId,
							CONTROLLER_RPC.playbackStartResource,
							{ resource, track },
							{ signal: combinedSignal },
						);
						if (generation !== this.playGeneration || combinedSignal.aborted || !started) return false;
					} else {
						if (this.bus.hasRpc(PLAYER_RPC.queueSetCurrent)) {
							this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueSetCurrent, { track });
						}
						await this.bus.requestRpc(
							this.playerId,
							CONTROLLER_RPC.playbackPlay,
							{ resource, to: track },
							{ signal: combinedSignal },
						);
						if (generation !== this.playGeneration || combinedSignal.aborted) return false;
					}

					const playResult: PlayResult = {
						track,
						query: "resource",
						requestedBy: options.requestedBy,
						voiceConnection: this.connection ?? undefined,
						player: this,
					};
					return playResult;
				}

				const rpcResult = await this.bus.requestRpc<
					{ query: string | Track | SearchResult | null; requestedBy?: TrackRequester; plugin?: string | string[] },
					{ ok: boolean; track: Track | null } | boolean
				>(this.playerId, PLAYER_RPC.play, { query, requestedBy: reqBy, plugin: options.plugin }, { signal: combinedSignal });

				if ((!isTTS && generation !== this.playGeneration) || combinedSignal.aborted) return false;

				const ok = typeof rpcResult === "object" ? rpcResult.ok : Boolean(rpcResult);
				if (!ok) return false;

				const track = typeof rpcResult === "object" && rpcResult.track ? rpcResult.track : this.currentTrack;
				if (!track) return false;

				const queryStr = typeof query === "string" ? query : (track.title ?? track.url ?? "");

				const playResult: PlayResult = {
					track,
					query: queryStr,
					requestedBy: options.requestedBy,
					voiceConnection: this.connection ?? undefined,
					player: this,
				};
				return playResult;
			});

		if (!isTTS) {
			this.playOperation = operation.then((res) => Boolean(res));
		}
		return operation.finally(() => {
			if (!isTTS && this.playAbortController === controller) this.playAbortController = null;
		});
	}
	public async playNext(): Promise<boolean> {
		if (this.destroyed) return false;
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot playNext while subscribed to another player");
			return false;
		}
		return this.action({ type: PLAYER_ACTION.skip })
			.then(() => this.isPlaying || this.currentTrack !== null)
			.catch(() => false);
	}
	public async pause(): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot pause while subscribed to another player");
			return false;
		}
		if (!this.currentTrack) return false;
		return this.action({ type: PLAYER_ACTION.pause })
			.then(() => this.isPaused)
			.catch(() => false);
	}
	public async resume(): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot resume while subscribed to another player");
			return false;
		}
		if (!this.currentTrack) return false;
		return this.action({ type: PLAYER_ACTION.resume })
			.then(() => this.isPlaying)
			.catch(() => false);
	}
	public async stop(): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot stop while subscribed to another player");
			return false;
		}
		this.invalidatePlay();
		return this.action({ type: PLAYER_ACTION.stop })
			.then(() => true)
			.catch(() => false);
	}
	public async seek(position: number): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot seek while subscribed to another player");
			return false;
		}
		const track = this.currentTrack;
		if (!track) {
			this.debug("[Player] No current track to seek");
			return false;
		}
		const totalDuration = track.duration > 1000 ? track.duration : track.duration * 1000;
		if (position < 0 || position > totalDuration) {
			this.debug(`[Player] Invalid seek position: ${position}ms (track duration: ${totalDuration}ms)`);
			return false;
		}
		this.invalidatePlay();
		return this.action({ type: PLAYER_ACTION.seek, position })
			.then(() => true)
			.catch((error) => {
				this.debug(`[Player] Seek failed at ${position}ms:`, error);
				return false;
			});
	}
	public async skip(
		indexOrOptions?: number | { index?: number; signal?: AbortSignal },
		maybeOptions?: { signal?: AbortSignal },
	): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot skip while subscribed to another player");
			return false;
		}
		let index: number | undefined;
		let signal: AbortSignal | undefined;
		if (typeof indexOrOptions === "number") {
			index = indexOrOptions;
			signal = maybeOptions?.signal;
		} else if (indexOrOptions && typeof indexOrOptions === "object") {
			index = indexOrOptions.index;
			signal = indexOrOptions.signal;
		} else if (maybeOptions && typeof maybeOptions === "object") {
			signal = maybeOptions.signal;
		}
		if (signal?.aborted) return false;
		if (typeof index === "number") {
			if (index < 0 || index >= this.queueSize) {
				this.debug(`[Player] No track found at index ${index}`);
				return false;
			}
		}
		const ttsState = this.readRegistry<{ disposed?: boolean; currentItem?: unknown; queue?: unknown[] }>("controller.tts.states");
		const ttsActive = Boolean(
			ttsState && !ttsState.disposed && (ttsState.currentItem !== null || (ttsState.queue?.length ?? 0) > 0),
		);
		if (!ttsActive) {
			this.invalidatePlay();
		}
		return this.action({ type: PLAYER_ACTION.skip, index, signal } as any)
			.then(() => !signal?.aborted)
			.catch(() => false);
	}
	private invalidatePlay(): void {
		this.playGeneration++;
		this.playAbortController?.abort();
	}
	public destroyCurrentStream(): void {
		void this.bus.action(this.playerId, { type: PLAYER_ACTION.stop });
	}
	public generateWillNext(): Track | null {
		return this.readRegistry<{ willNext: Track | null }>("controller.queue.states")?.willNext ?? null;
	}
	public preloadNextTrack(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.preloadNext, undefined);
	}
	public safeCancelPreload(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.preloadCancelSafe, undefined);
	}
	public preloadNext(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.preloadNext, undefined);
	}
	public cancelPreload(): void {
		this.bus.requestRpcSync<void, void>(this.playerId, PLAYER_RPC.preloadCancel, undefined);
	}
	public clearSlot(): void {
		this.bus.requestRpcSync<void, void>(this.playerId, PLAYER_RPC.preloadClear, undefined);
	}
	public async fadeResourceVolume(resource: AudioResource, from: number, to: number, durationMs: number): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.transitionFade, { resource, from, to, durationMs });
	}
	public async applyCrossfadeIn(resource: AudioResource, track: Track): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.transitionFadeIn, { resource, track });
	}
	public async applyCrossfadeOutCurrent(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.transitionFadeOutCurrent, undefined);
	}
	public async crossfadeSkipAndStop(): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.transitionSkipAndStop, undefined);
	}
	public getTrackMetadataValue(track: Track, key: string): any {
		return track?.metadata?.[key];
	}
	public resolveSmartTransitionDuration(track: Track): number {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.transitionDuration, { from: this.currentTrack, to: track });
	}
	public async maybeAlignToBeatBoundary(track?: Track): Promise<void> {
		const wait = this.bus.requestRpcSync<{ track: Track | null; positionMs: number }, number>(
			this.playerId,
			PLAYER_RPC.transitionBeatWait,
			{ track: track ?? this.currentTrack, positionMs: this.getTime().current },
		);
		if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
	}
	public getTrackTargetVolume(track: Track): number {
		return this.bus.requestRpcSync<{ track: Track | null }, number>(this.playerId, PLAYER_RPC.transitionTargetVolume, { track });
	}
	public attemptTrackRecovery(track: Track, session?: PlaybackSession): Promise<TrackLoadResult> {
		if (!session) return Promise.reject(new Error("attemptTrackRecovery requires an active PlaybackSession"));
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.playbackRecover, { track, session });
	}
	public promotePreloadToCurrent(track: Track): AudioResource | null {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.playbackPromotePreload, { track });
	}
	public createResource(stream: Stream.Readable, track: Track): AudioResource {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.resourceCreate, { stream, track });
	}
	public mergeTrackPreserveRef(target: Track, source: Track): Track {
		Object.assign(target, source);
		return target;
	}
	public async applyTrackMiddleware(track: Track): Promise<Track> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.trackMiddleware, { track });
	}
	public async getStream(track: Track): Promise<StreamInfo | TrackLoadResult | null> {
		const session = this.readRegistry<{ activeSession?: PlaybackSession | null }>("controller.playback.slots")?.activeSession;
		if (session) return this.bus.requestRpc(this.playerId, PLAYER_RPC.playbackLoadFreshCurrent, { track });
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.streamResolve, { track });
	}
	public isUnrecoverableStreamError(error: unknown): boolean {
		const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
		return isAbortError(error) || /unrecoverable|unsupported|not found|invalid source/.test(message);
	}
	public startTrack(track: Track, ..._args: any[]): Promise<void> {
		return this.action({ type: PLAYER_ACTION.play, track });
	}
	public startFromPreload(track: Track, ..._args: any[]): Promise<void> {
		return this.action({ type: PLAYER_ACTION.play, track });
	}
	public loadFreshStream(track: Track, session: PlaybackSession): Promise<TrackLoadResult> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.playbackLoadFresh, { track, session });
	}
	public async playRemote(_track: Track, stream: any, ..._args: any[]): Promise<boolean> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.playbackRemote, { track: _track, stream });
	}
	public ensureTTSPlayer(): boolean {
		return Boolean(this.readRegistry<{ ttsPlayer?: unknown }>("controller.tts.states")?.ttsPlayer);
	}
	public interruptWithTTSTrack(track: Track, ..._args: any[]): Promise<boolean> {
		return this.play(track).then((res) => Boolean(res));
	}
	public async previous(): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot previous while subscribed to another player");
			return false;
		}
		const track = this.bus.requestRpcSync<void, Track | null>(this.playerId, PLAYER_RPC.queuePrevious, undefined);
		if (!track) return false;
		this.clearLeaveTimeout();
		return this.startTrack(track)
			.then(() => true)
			.catch(() => false);
	}
	async save(track: Track, options?: SaveOptions | string): Promise<Stream.Readable> {
		const signal = typeof options === "object" ? options?.signal : undefined;
		try {
			return await this.bus.requestRpc(this.playerId, PLAYER_RPC.save, { track, options }, { signal });
		} catch (error) {
			this.debug("[Player] save error:", error);
			this.emit("playerError", error as Error, track);
			throw error;
		}
	}
	async saveVideo(track: Track, options?: SaveVideoOptions | string): Promise<Stream.Readable> {
		if (!track) throw new TypeError("A track is required to save video");
		const signal = typeof options === "object" ? options?.signal : undefined;
		try {
			return await this.bus.requestRpc(this.playerId, PLAYER_RPC.saveVideo, { track, options }, { signal });
		} catch (error) {
			this.debug("[Player] saveVideo error:", error);
			this.emit("playerError", error as Error, track);
			throw error;
		}
	}
	public loop(mode?: LoopMode | number): any {
		return mode === undefined ?
				(this.readRegistry<{ loopMode: LoopMode }>("controller.queue.states")?.loopMode ?? "off")
			:	this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueLoop, { mode });
	}
	public autoPlay(enabled?: boolean): boolean {
		return enabled === undefined ?
				(this.readRegistry<{ autoPlay: () => boolean }>("controller.queue.states")?.autoPlay() ?? false)
			:	this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueAutoPlay, { enabled });
	}
	public setWillNext(track: Track | null): Track | null {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueWillNext, { track });
	}
	public setCurrentTrack(track: Track | null): void {
		void this.action({ type: PLAYER_ACTION.queueSetCurrent, track });
	}
	public setVolume(value: number): boolean {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot setVolume while subscribed to another player");
			return false;
		}
		if (!Number.isFinite(value) || value < 0 || value > 200) return false;
		this.bus.requestRpcSync(this.playerId, PLAYER_RPC.volumeSet, { value });
		return true;
	}
	public shuffle(): void {
		this.bus.requestRpcSync<void, void>(this.playerId, PLAYER_RPC.queueShuffle, undefined);
	}
	public clearQueue(): void {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot clearQueue while subscribed to another player");
			return;
		}
		this.bus.requestRpcSync<void, void>(this.playerId, PLAYER_RPC.queueClear, undefined);
	}
	public async insert(query: string | Track | Track[], index = 0, requestedBy?: TrackRequester): Promise<boolean> {
		if (this.playbackMode === PlaybackMode.FORWARD) {
			this.debug("[Player] Cannot insert while subscribed to another player");
			return false;
		}
		return this.bus
			.requestRpc<{ query: string | Track | Track[]; index: number; requestedBy?: TrackRequester }, boolean>(
				this.playerId,
				PLAYER_RPC.queueInsert,
				{ query, index, requestedBy },
			)
			.catch(() => false);
	}
	public remove(index: number): Track | null {
		return this.bus.requestRpcSync<{ index: number }, Track | null>(this.playerId, PLAYER_RPC.queueRemove, { index });
	}
	public scheduleLeave(): void {
		this.bus.requestRpcSync(this.playerId, PLAYER_RPC.lifecycleScheduleLeave, {});
	}
	public clearLeaveTimeout(): void {
		this.bus.requestRpcSync(this.playerId, PLAYER_RPC.lifecycleClearLeaveTimeout, undefined);
	}
	public refreshPlayerResource(position = 0): Promise<boolean> {
		return this.bus
			.request(this.playerId, { type: BUS_REQUEST.resourceRefresh, requestId: createPlayerRequestId(), position } as any)
			.then(() => true)
			.catch(() => false);
	}
	private getExtensionInstances(): BaseExtension[] {
		const mgr = this.readRegistry<{ getAll: () => BaseExtension[] }>("controller.extension.managers");
		return mgr?.getAll() ?? [];
	}
	public saveSession(_options?: any): PlayerSession {
		const plugins = this.readRegistry<any[]>("controller.plugin.list") ?? [];
		return {
			guildId: this.guildId,
			currentTrack: this.currentTrack,
			position: this.currentResource?.playbackDuration || null,
			volume: this.volume,
			queue: this.queue.getTracks(),
			loopMode: this.queue.loop(),
			autoPlay: this.queue.autoPlay(),
			extensions: this.extensionNames,
			plugins: plugins.map((plugin: any) => plugin.name ?? plugin),
		};
	}
	public exitRemoteMode(): void {
		if (this.playbackMode !== PlaybackMode.REMOTE) return;
		this.debug("[Player] Exiting REMOTE mode, restoring native playback");
		this.bus.requestRpcSync(this.playerId, PLAYER_RPC.playbackExitRemote, undefined);
	}
	public getSerializableState(): object {
		return {
			guildId: this.guildId,
			queue: this.queue.getTracks(),
			currentTrack: this.currentTrack,
			volume: this.volume,
			isPlaying: this.isPlaying,
			isPaused: this.isPaused,
			loopMode: this.queue.loop(),
			autoPlay: this.queue.autoPlay(),
			filters: this.filter.getFilterString(),
			timestamp: Date.now(),
		};
	}
	public async restoreState(state: any): Promise<boolean> {
		try {
			if (typeof state?.volume === "number") this.setVolume(state.volume);
			if (state?.loopMode) this.queue.loop(state.loopMode);
			if (typeof state?.autoPlay === "boolean") this.queue.autoPlay(state.autoPlay);
			if (state?.filters) {
				const filterList = typeof state.filters === "string" ? state.filters.split(",").filter(Boolean) : state.filters;
				if (Array.isArray(filterList) && filterList.length > 0) {
					await this.filter.applyFilters(filterList);
				}
			}

			// Restore queue
			if (state?.queue && Array.isArray(state.queue)) {
				this.queue.clear();
				this.queue.addMultiple(state.queue);
			}

			this.debug("[Player] State restored");
			return true;
		} catch (error) {
			this.debug("[Player] Failed to restore state:", error);
			return false;
		}
	}
	public getStreamManagerStats(): any {
		return this.readRegistry<{ streamManager?: { getStats: () => any } }>("controller.stream.states")?.streamManager?.getStats() ?? {};
	}
	private readPositionFromRegistry(): { session: PlaybackSessionSnapshot | null; position: number | null } {
		const slot = this.readRegistry<{ activeSession?: PlaybackSession | null }>("controller.playback.slots");
		const activeSession = slot?.activeSession ?? null;
		const snapshot = activeSession?.snapshot() ?? null;
		if (!activeSession) return { session: null, position: null };
		const duration = Number(activeSession.resource?.playbackDuration);
		if (Number.isFinite(duration) && (duration > 0 || activeSession.position === 0)) {
			activeSession.updatePosition(activeSession.getPlaybackOffset() + duration);
		}
		return { session: snapshot, position: activeSession.position };
	}
	public getTime() {
		const { session, position } = this.readPositionFromRegistry();
		const track = session?.track ?? this.currentTrack;
		const isLive = Boolean(track?.isLive);
		if (isLive) return { current: 0, total: 0, format: "LIVE", formatted: { current: "LIVE", total: "LIVE" } };
		if (!track) return { current: 0, total: 0, format: "00:00", formatted: { current: "00:00", total: "00:00" } };
		const total = Math.floor(track.duration > 1000 ? track.duration : track.duration * 1000) | 0;
		const current = Math.max(0, Math.floor(position ?? session?.position ?? 0)) | 0;
		return {
			current,
			total,
			format: this.formatTime(current),
			formatted: { current: this.formatTimeCompact(current), total: this.formatTimeCompact(total) },
		};
	}
	public getProgressBar(options: ProgressBarOptions = {}): string {
		const {
			size = 20,
			barChar = "▬",
			progressChar = "🔘",
			timeFormat = "compact",
			showPercentage = false,
			showTime = true,
		} = options;
		const { session, position } = this.readPositionFromRegistry();
		const track = session?.track ?? this.currentTrack;
		const isLive = Boolean(track?.isLive);
		if (isLive || !track) return isLive ? "🔴 LIVE" : "";
		const total = track.duration > 1000 ? track.duration : track.duration * 1000;
		const current = Math.max(0, Number(position ?? session?.position ?? 0));
		if (!total) return this.formatTimeCompact(current);
		const ratio = Math.min(Math.max(current / total, 0), 1);
		const progress = Math.round(ratio * size);
		const filled = barChar.repeat(progress);
		const empty = barChar.repeat(Math.max(0, size - progress));
		const bar = progressChar === "none" || options.hideProgressChar ? filled + empty : filled + progressChar + empty;
		const formatTimeFn = timeFormat === "compact" ? this.formatTimeCompact.bind(this) : this.formatTime.bind(this);
		let result = showTime ? `${formatTimeFn(current)} ${bar} ${formatTimeFn(total)}` : bar;
		if (showPercentage) result += ` (${Math.round(ratio * 100)}%)`;
		return result;
	}
	public formatTime(ms: number): string {
		const totalSeconds = Math.floor(ms / 1000) | 0;
		const hours = Math.floor(totalSeconds / 3600) | 0;
		const minutes = Math.floor((totalSeconds % 3600) / 60) | 0;
		const seconds = totalSeconds % 60;
		const parts: string[] = [];
		if (hours > 0) {
			parts.push(String(hours));
			parts.push(String(minutes).padStart(2, "0"));
		} else parts.push(String(minutes));
		parts.push(String(seconds).padStart(2, "0"));
		return parts.join(":");
	}
	public formatTimeCompact(ms: number): string {
		const totalSeconds = Math.floor(ms / 1000) | 0;
		const hours = Math.floor(totalSeconds / 3600) | 0;
		const minutes = Math.floor((totalSeconds % 3600) / 60) | 0;
		const seconds = totalSeconds % 60;
		if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
		return `${minutes}:${String(seconds).padStart(2, "0")}`;
	}
	public action(action: PlayerActionMessage): Promise<void> {
		return this.actionExecutor.enqueue(action);
	}
	public query<K extends PlayerQuery>(query: K): Promise<PlayerQueryMap[K]> {
		return this.bus.query(this.playerId, query);
	}
	public subscribe(connection: VoiceConnection | WebAudioConnection | any): PlayerSubscription | undefined;
	public subscribe<K extends PlayerEventType>(type: K, listener: (event: Extract<PlayerEvent, { type: K }>) => void): () => void;
	public subscribe(targetOrType: VoiceConnection | WebAudioConnection | PlayerEventType | any, listener?: any): any {
		if (
			targetOrType &&
			typeof targetOrType === "object" &&
			(typeof targetOrType.prepareAudioPacket === "function" ||
				typeof targetOrType.dispatchAudio === "function" ||
				"joinConfig" in targetOrType ||
				"isWebAudioConnection" in targetOrType ||
				targetOrType instanceof WebAudioConnection)
		) {
			const audioPlayer = this.audioPlayer;
			if (!audioPlayer) throw new Error(`AudioPlayer is not available for player "${this.playerId}"`);
			const subscribeMethod = (audioPlayer as any)["subscribe"];
			if (typeof subscribeMethod !== "function") {
				throw new TypeError("AudioPlayer does not implement subscribe(connection)");
			}
			return subscribeMethod.call(audioPlayer, targetOrType);
		}
		return this.bus.subscribe(this.playerId, targetOrType, listener);
	}
	public addPlugin(plugin: BasePlugin): void {
		this.bus.requestRpcSync<{ plugin: BasePlugin }, void>(this.playerId, PLAYER_RPC.pluginAdd, { plugin });
	}
	public removePlugin(name: string): boolean {
		return this.bus.requestRpcSync<{ name: string }, boolean>(this.playerId, PLAYER_RPC.pluginRemove, { name });
	}
	public attachExtension(extension: BaseExtension): Promise<void> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.extensionAdd, { extension });
	}
	public detachExtension(extension: BaseExtension): boolean {
		return this.bus.requestRpcSync<{ extension: BaseExtension }, boolean>(this.playerId, PLAYER_RPC.extensionRemove, {
			extension,
		});
	}

	public subscribeTo(leader: Player | string, options?: { forwardMode?: boolean }): Promise<boolean> {
		return this.bus.requestRpc(this.playerId, PLAYER_RPC.forwardSubscribe, { leader, options });
	}
	public unsubscribeForward(reason?: string): boolean {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.forwardUnsubscribe, { reason });
	}
	public getForwardHealthStatus() {
		return this.bus.requestRpcSync(this.playerId, PLAYER_RPC.forwardHealth, undefined);
	}
	/**
	 * Teardown step 1 — abort workflow. Marks the player destroyed and cancels everything the facade
	 * itself owns (pending `play()` calls, queued/running actions) so nothing new reaches the
	 * controllers while `PlayerManager` detaches them. Idempotent.
	 */
	public abortWorkflow(): void {
		this.destroyed = true;
		this.invalidatePlay();
		this.actionExecutor.dispose();
		if (this.bus.hasRpc(PLAYER_RPC.connectionWebAudioClear)) {
			this.bus.requestRpcSync(this.playerId, PLAYER_RPC.connectionWebAudioClear, undefined);
		}
	}
	/**
	 * Destroys the player.
	 *
	 * A managed player is torn down by `PlayerManager.destroy(playerId)` so the order is always
	 * abort workflow -> controllers detach -> `completeDestroy()` (bus disposal last). Only a player
	 * without a manager (or one the manager no longer tracks) finishes the teardown itself.
	 */
	public destroy(): void {
		if (this.destroyed) return;
		if (this.manager?.requestDestroy(this)) return;
		this.abortWorkflow();
		this.completeDestroy();
	}
	/**
	 * Final teardown step: releases extension back-references, publishes "destroyed" and drops this
	 * player's bus subscriptions. `PlayerManager` calls it after every controller has detached;
	 * call `destroy()` instead of this method.
	 */
	public completeDestroy(deferDataDisposal = false): void {
		if (this.disposed) return;
		this.destroyed = true;
		try {
			const exts = this.getExtensionInstances();
			for (const ext of exts) {
				if (ext && (ext as any).player === this) {
					(ext as any).player = null;
				}
			}
		} catch {
			// ignore
		}
		this.disposeBus(deferDataDisposal);
		this.emit("playerDestroy");
		this.removeAllListeners();
	}
	/**
	 * Alias of {@link destroy}. It used to publish "destroyed" and drop the bus subscriptions on its
	 * own, which skipped the controller detach that `PlayerManager` performs first.
	 */
	public dispose(): void {
		this.destroy();
	}
	private disposeBus(deferDataDisposal: boolean): void {
		if (this.disposed) return;
		this.disposed = true;
		this.invalidatePlay();
		this.actionExecutor.dispose();
		for (const unsub of this.busUnsubscribers.splice(0)) unsub();
		this.queueFacade = null;
		this.filterFacade = null;
		this.bus.publish(this.playerId, BUS_EVENT.destroyed);
		if (!deferDataDisposal) PlayerDataRegistry.for(this.bus).disposePlayer(this.routingPlayerId);
		this.bus.disposePlayer(this.playerId);
	}
}
