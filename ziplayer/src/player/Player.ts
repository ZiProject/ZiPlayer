import { EventEmitter } from "node:events";
import type { AudioPlayer, AudioResource, VoiceConnection } from "@discordjs/voice";
import { isBusExecError, type Bus, type ExecOptions } from "../bus";
import type { ControllerSet, PlayerHandle } from "../controllers";
import type { FlowRegistry } from "../flows";
import type { WebAudioConnection } from "../output/WebAudioConnection";
import type { FilterRunner, PlayerFilter } from "../structures/PlayerFilter";
import { parseLoopMode, type PlayerQueue } from "../structures/PlayerQueue";
import type {
	AudioFilter,
	ForwardHealthStatus,
	LoopMode,
	LoopModeInput,
	PlayerOptions,
	PlayerSession,
	PlayOptions,
	ProgressBarOptions,
	SaveOptions,
	SaveVideoOptions,
	SearchOptions,
	SearchResult,
	SourcePlugin,
	SourcePluginLike,
	Track,
	TrackMiddleware,
	Requester,
	VoiceChannel,
} from "../types";
import { PlaybackMode } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";

export interface PlayerWebAudioRegistration {
	readonly id: string;
	readonly name: string;
	readonly connection?: WebAudioConnection;
	disconnect(): Promise<boolean>;
}

export function assertVoiceChannel(channel: unknown): asserts channel is VoiceChannel {
	if (
		!channel ||
		typeof channel !== "object" ||
		typeof (channel as any).id !== "string" ||
		!(channel as any).guild ||
		((channel as any).type !== undefined && (channel as any).type !== 2 && (channel as any).type !== "GuildVoice")
	) {
		throw new TypeError("Invalid voice channel: requires a Guild VoiceChannel");
	}
}

function isRequester(value: unknown): value is Requester {
	return (typeof value === "string" && Boolean(value.trim())) || (value !== null && typeof value === "object");
}

function normalizeTrackMetadata(resource: AudioResource, metadata: unknown, requestedBy?: Requester): Track {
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

export interface PlayerHost {
	readonly bus: Bus;
	readonly flows: FlowRegistry;
	readonly controllers: ControllerSet;
	onPlayerIdChange(oldId: string, newId: string, player: Player): void;
	onPlayerDestroyed(playerId: string): void;
}

export class Player extends EventEmitter {
	private _id: string;
	public readonly options: PlayerOptions;
	public readonly userdata: Record<string, any>;
	private _destroyed = false;
	private readonly trackMiddlewares: TrackMiddleware[] | TrackMiddleware | undefined;
	private readonly attachedExtensions = new Map<string, any>();
	private readonly warnedDeprecations = new Set<string>();

	public constructor(
		guildId: string,
		options: PlayerOptions = {},
		private readonly host: PlayerHost,
	) {
		super();
		this._id = guildId;
		const lowPerformance = options.lowPerformance ?? PLAYER_DEFAULTS.lowPerformance;
		this.options = {
			leaveOnEnd: PLAYER_DEFAULTS.leaveOnEnd,
			leaveOnEmpty: PLAYER_DEFAULTS.leaveOnEmpty,
			pauseOnEmpty: PLAYER_DEFAULTS.pauseOnEmpty,
			leaveTimeout: PLAYER_DEFAULTS.leaveTimeout,
			volume: PLAYER_DEFAULTS.volume,
			quality: PLAYER_DEFAULTS.quality,
			selfDeaf: PLAYER_DEFAULTS.selfDeaf,
			selfMute: PLAYER_DEFAULTS.selfMute,
			group: PLAYER_DEFAULTS.group,
			lowPerformance,
			...options,
			extractorTimeout: options.extractorTimeout ?? PLAYER_DEFAULTS.extractorTimeout,
			preload: {
				enabled: !lowPerformance,
				...options.preload,
			},
			fade: {
				...PLAYER_DEFAULTS.fade,
				...options.fade,
			},
			crossfade: {
				enabled: !lowPerformance,
				durationMs: PLAYER_DEFAULTS.crossfade.durationMs,
				...options.crossfade,
			},
			antiStuck: {
				...PLAYER_DEFAULTS.antiStuck,
				...options.antiStuck,
			},
			tts: {
				mode: lowPerformance ? PLAYER_DEFAULTS.tts.lowPerformanceMode : PLAYER_DEFAULTS.tts.mode,
				interrupt: PLAYER_DEFAULTS.tts.interrupt,
				backgroundVolume: PLAYER_DEFAULTS.tts.backgroundVolume,
				maxTimeTts: PLAYER_DEFAULTS.tts.maxTimeTts,
				fadeMs: PLAYER_DEFAULTS.tts.fadeMs,
				...options.tts,
			},
		};
		if (options.smartTransition?.enabled) {
			this.warnDeprecated("PlayerOptions.smartTransition", "Use PlayerOptions.crossfade instead.");
		}
		if (options.loudnessNormalization?.enabled) {
			this.warnDeprecated("PlayerOptions.loudnessNormalization", "This option will be removed in a future version.");
		}
		this.userdata = { ...(options.userdata ?? {}) };
		this.trackMiddlewares = options.trackMiddleware;

		this.host.bus.emit(
			this._id,
			"player.created",
			{
				playerId: this._id,
				player: this,
				options: this.options,
				trackMiddlewares: this.trackMiddlewares,
			},
			"Player",
		);
	}

	private warnDeprecated(api: string, replacement: string): void {
		if (this.warnedDeprecations.has(api)) return;
		this.warnedDeprecations.add(api);
		this.host.bus.logLine("warn", `[ZiPlayer] Deprecated: ${api} is deprecated. ${replacement}`);
	}

	public get id(): string {
		return this._id;
	}
	public get bus(): Bus {
		return this.host.bus;
	}
	public get playerId(): string {
		return this._id;
	}
	public get guildId(): string {
		return this._id;
	}
	public get isDestroyed(): boolean {
		return this._destroyed;
	}
	public get isPaused(): boolean {
		return this.host.controllers.play.isPaused(this._id);
	}
	public get isPlaying(): boolean {
		return Boolean(this.host.controllers.queue.get(this._id)?.currentTrack && !this.isPaused);
	}
	public get isLive(): boolean {
		return Boolean(this.queue.currentTrack?.isLive);
	}
	public get isIdle(): boolean {
		return !this.isPlaying && !this.isPaused && !this.queue.currentTrack;
	}
	public get isBuffering(): boolean {
		return this.audioPlayer?.state?.status === "buffering";
	}
	public get currentTrack(): Track | null {
		return this.queue.currentTrack;
	}
	public get previousTracks(): Track[] {
		return this.queue.previousTracks;
	}
	public get previousTrack(): Track | null {
		return this.queue.previousTracks.at(-1) ?? null;
	}
	public get volume(): number {
		return this.host.controllers.audio.get(this._id)?.volume ?? this.options.volume ?? 100;
	}
	public get audioPlayer(): AudioPlayer | undefined {
		return this.host.controllers.audio.getAudioPlayer(this._id);
	}
	public get connection(): VoiceConnection | null {
		return this.host.controllers.connections.getDiscordConnection(this._id);
	}
	public get connections(): Array<VoiceConnection | WebAudioConnection> {
		const discord = this.connection;
		return [...(discord ? [discord] : []), ...this.getWebAudioSubscribers()];
	}
	public get playbackMode(): PlaybackMode {
		return this.host.controllers.play.getMode(this._id);
	}
	/** @deprecated Use `isDestroyed` instead. */
	public get destroyed(): boolean {
		this.warnDeprecated("Player.destroyed", "Use player.isDestroyed instead.");
		return this._destroyed;
	}
	/** @deprecated Use `host.controllers.audio` or `audioPlayer` instead. */
	public get currentResource(): AudioResource | null {
		this.warnDeprecated("Player.currentResource", "Use audioPlayer state or audio controller instead.");
		return this.host.controllers.audio.get(this._id)?.activeResource ?? null;
	}
	/** @deprecated Use `Boolean(player.connection || player.getWebAudioSubscribers().length)` instead. */
	public get hasOutput(): boolean {
		this.warnDeprecated("Player.hasOutput", "Use Boolean(player.connection || player.getWebAudioSubscribers().length) instead.");
		return Boolean(this.connection || this.getWebAudioSubscribers().length > 0);
	}
	/** @deprecated Use `queue.size` instead. */
	public get queueSize(): number {
		this.warnDeprecated("Player.queueSize", "Use player.queue.size instead.");
		return this.queue.size;
	}
	/** @deprecated Use `player.queue.tracks` instead. */
	public get upcomingTracks(): Track[] {
		this.warnDeprecated("Player.upcomingTracks", "Use player.queue.tracks instead.");
		return this.queue.tracks;
	}
	/** @deprecated Use `player.queue.relatedTracks` instead. */
	public get relatedTracks(): Track[] {
		this.warnDeprecated("Player.relatedTracks", "Use player.queue.relatedTracks instead.");
		return this.queue.relatedTracks;
	}
	/** @deprecated Use `player.getForwardHealthStatus()` instead. */
	public get forwardLeader(): string | null {
		this.warnDeprecated("Player.forwardLeader", "Use player.getForwardHealthStatus().details?.leaderId instead.");
		return this.host.controllers.forward.getLeaderId(this._id);
	}
	/** @deprecated Use `player.getForwardHealthStatus()` instead. */
	public get forwardFollowers(): ReadonlySet<string> {
		this.warnDeprecated("Player.forwardFollowers", "Use player.getForwardHealthStatus() instead.");
		return new Set(this.host.controllers.forward.getFollowerIds(this._id));
	}
	public get hasFilters(): boolean {
		return this.host.controllers.stream.hasFilters(this._id);
	}
	/** @deprecated Use `player.filter.active` instead. */
	public get filters(): AudioFilter[] {
		this.warnDeprecated("Player.filters", "Use player.filter.active instead.");
		return this.filter.active;
	}

	/** The queue object owned by `QueueController`. */
	public get queue(): PlayerQueue {
		return this.host.controllers.queue.ensure(this._id);
	}

	/** The filter object owned by `StreamController`. */
	public get filter(): PlayerFilter {
		return this.host.controllers.stream.filter(this._id).bind(this.runFilter);
	}

	/** Returns a check that turns true once `stop()` ran after this call. */
	private stopWatch(): () => boolean {
		const play = this.host.controllers.play;
		const epoch = play.stopEpoch(this._id);
		return () => !this._destroyed && play.stopEpoch(this._id) !== epoch;
	}

	/** Start a picked track unless `stop()` ran meanwhile. Resolves `false` when it was stopped. */
	private async startUnlessStopped(
		stopped: () => boolean,
		input: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<boolean> {
		if (stopped()) return false;
		try {
			await this.host.bus.exec("play.startOrSkip", input, this.execOpts({ signal }));
		} catch (err) {
			if (stopped() && !signal?.aborted && isBusExecError(err) && err.code === "ABORTED") return false;
			throw err;
		}
		return !stopped();
	}

	private execOpts(extra?: ExecOptions): ExecOptions {
		return { playerId: this._id, source: "Player", ...extra };
	}

	private readonly runFilter: FilterRunner = async (action, extra, apply) => {
		const stream = this.host.controllers.stream;
		const id = this._id;
		if (this._destroyed) throw new Error("Player has been destroyed");
		try {
			const state = await this.host.flows.run(
				"filter.apply",
				{ playerId: id, player: this.handle(), action, reposition: apply, ...extra },
				this.execOpts({ playerId: id }),
			);
			return (state?.filters as AudioFilter[] | undefined) ?? stream.getFilters(id);
		} catch (err) {
			if (isBusExecError(err) && (err.code === "LANE_REPLACED" || err.code === "ABORTED")) {
				return stream.getFilters(id);
			}
			throw err;
		}
	};

	/** @internal state handed to flows (`state.player`). */
	public handle(): PlayerHandle {
		const self = this;
		return {
			get id() {
				return self._id;
			},
			get options() {
				return self.options;
			},
			get hasFilters() {
				return self.hasFilters;
			},
			get volume() {
				return self.volume;
			},
			get isPaused() {
				return self.isPaused;
			},
			get isPlaying() {
				return self.isPlaying;
			},
			get audioPlayer() {
				return self.audioPlayer;
			},
			get trackMiddleware() {
				return self.trackMiddlewares;
			},
		};
	}

	private resolvePlayOptions(optionsOrRequestedBy?: PlayOptions | Requester): PlayOptions {
		if (
			optionsOrRequestedBy &&
			typeof optionsOrRequestedBy === "object" &&
			("requestedBy" in optionsOrRequestedBy ||
				"voiceChannel" in optionsOrRequestedBy ||
				"plugin" in optionsOrRequestedBy ||
				"signal" in optionsOrRequestedBy)
		) {
			return optionsOrRequestedBy as PlayOptions;
		}
		return optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as Requester } : {};
	}

	private async runEnqueueFlow(
		flowName: "play.request" | "play.next",
		query: string | Track | Track[],
		optionsOrRequestedBy?: PlayOptions | Requester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[];
		requestedBy?: Requester;
		player: Player;
	}> {
		if (this._destroyed) throw new Error("Player has been destroyed");
		const options = this.resolvePlayOptions(optionsOrRequestedBy);
		const stopped = this.stopWatch();
		let state;
		try {
			state = await this.host.flows.run(
				flowName,
				{
					playerId: this._id,
					player: this.handle(),
					query,
					requestedBy: options.requestedBy,
					options,
				},
				this.execOpts({ signal: options.signal }),
			);
		} catch (err) {
			if (stopped() && !options.signal?.aborted && isBusExecError(err) && err.code === "ABORTED") {
				return { track: null, tracks: [], query, requestedBy: options.requestedBy, player: this };
			}
			throw err;
		}
		const track = state?.track ?? this.queue.currentTrack;
		if (track && options.requestedBy !== undefined) {
			track.requestedBy = options.requestedBy;
		}
		return {
			track: track ?? null,
			tracks: state?.tracks ?? (track ? [track] : []),
			query,
			requestedBy: options.requestedBy,
			player: this,
		};
	}

	public async play(
		query: string | Track | Track[] | SearchResult | AudioResource | null = null,
		optionsOrRequestedBy?: PlayOptions | Requester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[] | SearchResult | AudioResource | null;
		requestedBy?: Requester;
		player: Player;
	}> {
		if (this._destroyed) throw new Error("Player has been destroyed");
		const options = this.resolvePlayOptions(optionsOrRequestedBy);
		if (options.signal?.aborted) {
			return { track: null, tracks: [], query, requestedBy: options.requestedBy, player: this };
		}

		if (options.voiceChannel !== undefined) {
			const conn = this.connection;
			const isReady = conn && (conn.state?.status === "ready" || (conn.state as any)?.status === 0);
			const currentChannelId = (conn as any)?.joinConfig?.channelId;
			if (!isReady || (currentChannelId && currentChannelId !== options.voiceChannel.id)) {
				assertVoiceChannel(options.voiceChannel);
				await this.connect(options.voiceChannel);
			}
		}

		if (query === null) {
			if (this.followerBlocked("play")) return { track: null, tracks: [], query: null, player: this };
			if (this.isPaused) {
				await this.resume();
				const current = this.queue.currentTrack;
				return {
					track: current,
					tracks: current ? [current] : [],
					query: null,
					requestedBy: options.requestedBy,
					player: this,
				};
			}
			const audioSlot = this.host.controllers.audio.get(this._id);
			const hasActiveAudio = Boolean(audioSlot?.activeResource || (audioSlot?.mixer && audioSlot.mixerSlotId));
			if (!hasActiveAudio) {
				const stopped = this.stopWatch();
				const qEntry = this.host.controllers.queue.ensure(this._id);
				const target =
					qEntry.currentTrack ?? (await this.host.bus.value<Track | null>("next.pick", { playerId: this._id }, this.execOpts()));
				if (!target) {
					return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
				}
				const position = qEntry.restoredPosition ?? 0;
				qEntry.restoredPosition = undefined;
				const started = await this.startUnlessStopped(
					stopped,
					{ playerId: this._id, player: this.handle(), track: target, fallback: false, ...(position > 0 ? { position } : {}) },
					options.signal,
				);
				if (!started) return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
				return {
					track: target,
					tracks: [target],
					query: null,
					requestedBy: options.requestedBy,
					player: this,
				};
			}
			const current = this.queue.currentTrack;
			return {
				track: current,
				tracks: current ? [current] : [],
				query: null,
				requestedBy: options.requestedBy,
				player: this,
			};
		}

		const isResource =
			query && typeof query === "object" && ("playStream" in query || ("readable" in query && "playbackDuration" in query));
		if (isResource) {
			if (this.followerBlocked("play")) return { track: null, tracks: [], query, player: this };
			const resource = query as AudioResource;
			const track = normalizeTrackMetadata(resource, resource.metadata, options.requestedBy);
			resource.metadata = track;
			this.host.controllers.queue.ensure(this._id).currentTrack = track;
			await this.host.bus.exec("audio.play", { playerId: this._id, resource, track }, this.execOpts({ signal: options.signal }));
			return {
				track,
				tracks: [track],
				query: "resource",
				requestedBy: options.requestedBy,
				player: this,
			};
		}

		if (typeof query === "object" && "tracks" in query && Array.isArray(query.tracks)) {
			if (query.tracks.length === 0) {
				return { track: null, tracks: [], query, requestedBy: options.requestedBy, player: this };
			}
			const input = query.playlist ? query.tracks : query.tracks[0];
			return this.runEnqueueFlow("play.request", input, options);
		}

		return this.runEnqueueFlow("play.request", query as string | Track | Track[], optionsOrRequestedBy);
	}

	public async playNext(
		query?: string | Track | Track[] | null,
		optionsOrRequestedBy?: PlayOptions | Requester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[] | null;
		requestedBy?: Requester;
		player: Player;
	}> {
		if (query === undefined || query === null) {
			const options = this.resolvePlayOptions(optionsOrRequestedBy);
			if (this.followerBlocked("playNext")) return { track: null, tracks: [], query: null, player: this };
			const stopped = this.stopWatch();
			const next = await this.host.bus.value<Track | null>("next.pick", { playerId: this._id }, this.execOpts());
			if (!next) {
				return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
			}
			await this.host.bus.exec("play.clearPause", { playerId: this._id }, this.execOpts());
			const started = await this.startUnlessStopped(
				stopped,
				{ playerId: this._id, player: this.handle(), track: next, fallback: false },
				options.signal,
			);
			if (!started) return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
			return {
				track: next,
				tracks: [next],
				query: null,
				requestedBy: options.requestedBy ?? next.requestedBy,
				player: this,
			};
		}
		return this.runEnqueueFlow("play.next", query, optionsOrRequestedBy);
	}

	/** A follower plays the leader's audio: it must not drive playback or its queue. */
	private followerBlocked(api: string): boolean {
		if (this.playbackMode !== PlaybackMode.FORWARD) return false;
		this.host.bus.logLine("debug", `[Player] ${api} ignored: ${this._id} is following another player`);
		return true;
	}

	public async pause(): Promise<boolean> {
		if (this._destroyed || this.followerBlocked("pause")) return false;
		return Boolean(await this.host.bus.value("play.pause", { playerId: this._id }, this.execOpts()));
	}

	public async resume(): Promise<boolean> {
		if (this.followerBlocked("resume")) return false;
		return Boolean(await this.host.bus.value("play.resume", { playerId: this._id }, this.execOpts()));
	}

	public async stop(): Promise<boolean> {
		if (this.followerBlocked("stop")) return false;
		await this.host.bus.exec("play.stop", { playerId: this._id, clearQueue: true }, this.execOpts());
		return true;
	}

	public async skip(
		indexOrOptions?: number | { index?: number; signal?: AbortSignal },
		maybeOptions?: { signal?: AbortSignal },
	): Promise<Track | null> {
		if (this.followerBlocked("skip")) return null;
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
		if (signal?.aborted) return null;
		if (typeof index === "number" && (index < 0 || index >= this.queue.size)) {
			return null;
		}
		return (
			(await this.host.bus.value<Track | null>(
				"skip",
				{ playerId: this._id, player: this.handle(), index },
				this.execOpts({ signal }),
			)) ?? null
		);
	}

	public async previous(): Promise<Track | null> {
		if (this.followerBlocked("previous")) return null;
		return (
			(await this.host.bus.value<Track | null>("previous", { playerId: this._id, player: this.handle() }, this.execOpts())) ??
			null
		);
	}

	public async seek(position: number): Promise<boolean> {
		if (this._destroyed || this.followerBlocked("seek")) return false;
		try {
			const state = await this.host.flows.run("seek", { playerId: this._id, player: this.handle(), position }, this.execOpts());
			return Boolean(state?.ok);
		} catch (err) {
			if (isBusExecError(err) && (err.code === "LANE_REPLACED" || err.code === "ABORTED")) return false;
			throw err;
		}
	}

	public setVolume(volume: number): boolean {
		if (this.followerBlocked("setVolume")) return false;
		return this.host.controllers.audio.setVolume(this._id, volume);
	}

	/**
	 * Reads or sets the loop mode: `0`/`"off"`, `1`/`"track"`, `2`/`"queue"`, `3`/`"autoplay"`.
	 * The modes exclude each other.
	 */
	public async loop(mode?: LoopModeInput): Promise<LoopMode> {
		if (mode === undefined) {
			const { loopMode, autoPlay } = this.queue;
			return loopMode === "off" && autoPlay ? "autoplay" : loopMode;
		}
		const parsed = parseLoopMode(mode);
		if (parsed === undefined) throw new RangeError(`Invalid loop mode: ${mode}`);
		return (await this.host.bus.value<LoopMode>("queue.loop", { playerId: this._id, mode: parsed }, this.execOpts())) ?? parsed;
	}

	public autoPlay(enabled?: boolean): boolean {
		if (enabled !== undefined) {
			this.queue.autoPlay = enabled;
		}
		return this.queue.autoPlay;
	}

	public async shuffle(): Promise<void> {
		await this.host.bus.exec("queue.shuffle", { playerId: this._id }, this.execOpts());
	}

	public async insert(query: string | Track | Track[] | SearchResult, index?: number, requestedBy?: Requester): Promise<number> {
		if (this.followerBlocked("insert")) return this.queue.size;
		const input = typeof query === "string" ? await this.search(query, { requestedBy }) : query;

		let list: Track[];
		let by = requestedBy;
		if (Array.isArray(input)) list = input;
		else if ("tracks" in input) {
			list = input.playlist ? input.tracks : input.tracks.slice(0, 1);
			by ??= input.requestedBy;
		} else list = [input];

		if (list.length === 0) return this.queue.size;
		const tracks = list.map((t) => (by !== undefined && !t.requestedBy ? { ...t, requestedBy: by } : t));
		return (
			(await this.host.bus.value<number>("queue.insert", { playerId: this._id, tracks, index }, this.execOpts())) ??
			this.queue.size
		);
	}

	public async remove(index: number): Promise<Track | null> {
		return (await this.host.bus.value<Track | null>("queue.remove", { playerId: this._id, index }, this.execOpts())) ?? null;
	}

	public async clearQueue(): Promise<void> {
		if (this.followerBlocked("clearQueue")) return;
		await this.host.bus.exec("queue.clear", { playerId: this._id }, this.execOpts());
	}

	public connect(channel: VoiceChannel, options?: { deaf?: boolean; mute?: boolean; group?: string }): Promise<VoiceConnection>;
	public connect(connection: WebAudioConnection, options?: { id?: string; name?: string }): Promise<PlayerWebAudioRegistration>;
	public async connect(
		channelOrWebAudio: VoiceChannel | WebAudioConnection,
		options?: any,
	): Promise<VoiceConnection | PlayerWebAudioRegistration> {
		const isWeb = Boolean(channelOrWebAudio && typeof (channelOrWebAudio as any).attachSocket === "function");
		if (!isWeb) {
			assertVoiceChannel(channelOrWebAudio);
		}
		const state = await this.host.flows.run(
			"conn.connect",
			{
				playerId: this._id,
				kind: isWeb ? "webaudio" : "discord",
				channel: channelOrWebAudio,
				connection: isWeb ? channelOrWebAudio : undefined,
				options,
			},
			this.execOpts(),
		);
		if (isWeb) {
			const id = state.connectionId ?? options?.id ?? (channelOrWebAudio as WebAudioConnection).sessionId ?? "webaudio";
			const name = options?.name ?? `WebAudio (${id})`;
			return {
				id,
				name,
				connection: channelOrWebAudio as WebAudioConnection,
				disconnect: () => this.disconnectWebAudio(id),
			};
		}
		return state.connection as VoiceConnection;
	}

	public async disconnect(options?: { silent?: boolean }): Promise<void> {
		await this.host.bus.exec("conn.destroy", { playerId: this._id, silent: options?.silent }, this.execOpts());
	}

	public async disconnectWebAudio(id: string): Promise<boolean> {
		await this.host.bus.exec("conn.destroy", { playerId: this._id, id }, this.execOpts());
		return true;
	}

	public getWebAudioSubscribers(): WebAudioConnection[] {
		return this.host.controllers.connections.getWebAudioConnections(this._id);
	}

	public async search(query: string, optionsOrRequestedBy?: SearchOptions | Requester): Promise<SearchResult> {
		const options: SearchOptions =
			(
				optionsOrRequestedBy &&
				typeof optionsOrRequestedBy === "object" &&
				("plugin" in optionsOrRequestedBy || "signal" in optionsOrRequestedBy || "requestedBy" in optionsOrRequestedBy)
			) ?
				(optionsOrRequestedBy as SearchOptions)
			: optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as Requester }
			: {};
		const res = await this.host.bus.value<SearchResult>(
			"search.resolve",
			{ playerId: this._id, query, requestedBy: options.requestedBy, options },
			this.execOpts({ mode: "first", signal: options.signal }),
		);
		return res ?? { tracks: [], query };
	}

	public async getRelatedTracks(track: Track): Promise<Track[]> {
		const related = this.queue.relatedTracks ?? (await this.refreshRelatedTracks(track));
		return related;
	}

	public async refreshRelatedTracks(track?: Track): Promise<Track[]> {
		const results = await this.host.bus.exec(
			"related.get",
			{ track: track ?? this.previousTracks?.at(-1) ?? this.queue.currentTrack },
			this.execOpts({ mode: "parallel" }),
		);
		return results.flat().filter(Boolean) as Track[];
	}

	public getTime(): {
		current: number;
		total: number;
		format: string;
		formattedCurrent: string;
		formattedTotal: string;
		formatted: { current: string; total: string };
	} {
		const audioSlot = this.host.controllers.audio.get(this._id);
		const track = audioSlot?.activeTrack ?? this.queue.currentTrack;
		const isLive = Boolean(track?.isLive);
		if (isLive) {
			return {
				current: 0,
				total: 0,
				format: "LIVE",
				formattedCurrent: "LIVE",
				formattedTotal: "LIVE",
				formatted: { current: "LIVE", total: "LIVE" },
			};
		}
		if (!track) {
			return {
				current: 0,
				total: 0,
				format: "00:00",
				formattedCurrent: "00:00",
				formattedTotal: "00:00",
				formatted: { current: "00:00", total: "00:00" },
			};
		}
		const rawTotal = track.duration ?? 0;
		const total = Math.floor(rawTotal > 1000 ? rawTotal : rawTotal * 1000) | 0;
		const current = Math.max(0, Math.floor(this.host.controllers.audio.getPlaybackDurationMs(this._id))) | 0;
		const formattedCurrent = this.formatTimeCompact(current);
		const formattedTotal = this.formatTimeCompact(total);
		return {
			current,
			total,
			format: this.formatTime(current),
			formattedCurrent,
			formattedTotal,
			formatted: { current: formattedCurrent, total: formattedTotal },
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
		const audioSlot = this.host.controllers.audio.get(this._id);
		const track = audioSlot?.activeTrack ?? this.queue.currentTrack;
		const isLive = Boolean(track?.isLive);
		if (isLive || !track) return isLive ? "🔴 LIVE" : "";
		const rawTotal = track.duration ?? 0;
		const total = rawTotal > 1000 ? rawTotal : rawTotal * 1000;
		const current = Math.max(0, Number(this.host.controllers.audio.getPlaybackDurationMs(this._id)));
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
		if (!Number.isFinite(ms) || ms < 0) return "0:00";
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
		if (!Number.isFinite(ms) || ms < 0) return "0:00";
		const totalSeconds = Math.floor(ms / 1000) | 0;
		const hours = Math.floor(totalSeconds / 3600) | 0;
		const minutes = Math.floor((totalSeconds % 3600) / 60) | 0;
		const seconds = totalSeconds % 60;
		if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
		return `${minutes}:${String(seconds).padStart(2, "0")}`;
	}

	public getSerializableState(): PlayerSession {
		const entry = this.host.controllers.queue.ensure(this._id);
		return {
			guildId: this._id,
			queue: entry.tracks.slice(),
			currentTrack: entry.currentTrack,
			volume: this.volume,
			loopMode: entry.loopMode,
			autoPlay: entry.autoPlay,
			position: this.getTime().current,
			extensions: [...this.attachedExtensions.keys()],
			plugins: this.host.controllers.plugins.listPlugins(this._id).map((p) => p.name),
			userdata: { ...this.userdata },
		};
	}

	public async restoreState(session: PlayerSession): Promise<void> {
		this.queue.restore(session);
		if (typeof session.volume === "number") await this.setVolume(session.volume);
		if (session.userdata) Object.assign(this.userdata, session.userdata);
	}

	public saveSession(): PlayerSession {
		return this.getSerializableState();
	}

	/** @deprecated Use `saveAudio(track, options)` instead. */
	public async save(track: Track, options: SaveOptions | string = {}): Promise<any> {
		this.warnDeprecated("Player.save()", "Use player.saveAudio(track, options) instead.");
		const normalized: SaveOptions = typeof options === "string" ? { filename: options } : options;
		return this.saveAudio(track, normalized);
	}

	public async saveAudio(track: Track, options: SaveOptions = {}): Promise<any> {
		return this.host.bus.value("save.audio", { playerId: this._id, track, options }, this.execOpts({ signal: options.signal }));
	}

	public async saveVideo(track: Track, options: SaveVideoOptions = {}): Promise<any> {
		return this.host.bus.value("save.video", { playerId: this._id, track, options }, this.execOpts({ signal: options.signal }));
	}

	public changePlayerId(newPlayerId: string | { id: string }): this {
		const nextId = typeof newPlayerId === "string" ? newPlayerId : newPlayerId.id;
		if (!nextId || nextId === this._id) return this;
		const oldId = this._id;
		this.host.onPlayerIdChange(oldId, nextId, this);
		this._id = nextId;
		this.emit("playerIdChange", nextId, oldId);
		return this;
	}

	public async subscribeTo(leader: Player | string): Promise<boolean> {
		const leaderId = typeof leader === "string" ? leader : leader.id;
		return Boolean(await this.host.bus.value("forward.subscribe", { followerId: this._id, leaderId }, this.execOpts()));
	}

	public async unsubscribeForward(reason?: string): Promise<void> {
		await this.host.bus.exec("forward.unsubscribe", { followerId: this._id, reason }, this.execOpts());
	}

	public getForwardHealthStatus(): ForwardHealthStatus {
		return this.host.controllers.forward.getStatus(this._id);
	}

	public addPlugin(plugin: SourcePluginLike): SourcePlugin {
		return this.host.controllers.plugins.addPlugin(plugin, this._id);
	}

	public removePlugin(plugin: string | SourcePlugin): boolean {
		return this.host.controllers.plugins.removePlugin(plugin, this._id);
	}

	public async attachExtension(ext: any): Promise<void> {
		if (!ext || typeof ext !== "object") return;
		const name = ext.name ?? "extension";
		this.attachedExtensions.set(name, ext);
		if (typeof ext.attach === "function") await ext.attach(this._id, this);
	}

	public async detachExtension(nameOrExt: string | { name?: string }): Promise<boolean> {
		const name = typeof nameOrExt === "string" ? nameOrExt : nameOrExt?.name;
		if (!name) return false;
		const ext = this.attachedExtensions.get(name);
		if (!ext) return false;
		this.attachedExtensions.delete(name);
		if (typeof ext.detach === "function") await ext.detach(this._id);
		return true;
	}

	public setWillNext(track: Track | null): void {
		this.host.controllers.queue.ensure(this._id).willNext = track;
	}

	public async exitRemoteMode(): Promise<void> {
		await this.host.bus.exec("remote.exit", { playerId: this._id }, this.execOpts());
	}

	public async destroy(): Promise<void> {
		if (this._destroyed) return;
		this._destroyed = true;
		this.host.bus.abortPlayer(this._id);
		for (const name of [...this.attachedExtensions.keys()]) {
			await this.detachExtension(name).catch(() => {});
		}
		await this.host.flows.run("player.destroy", { playerId: this._id }, this.execOpts()).catch(() => {});
		this.host.controllers.detachPlayer(this._id);
		this.host.onPlayerDestroyed(this._id);
		this.removeAllListeners();
	}
}
