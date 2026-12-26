import { EventEmitter } from "node:events";
import type { AudioPlayer, AudioResource, VoiceConnection } from "@discordjs/voice";
import { isBusExecError, type Bus } from "../bus";
import type { ControllerSet, PlayerHandle } from "../controllers";
import type { FlowRegistry } from "../flows";
import type { WebAudioConnection } from "../output/WebAudioConnection";
import { PREDEFINED_FILTERS } from "../types/filter";
import {
	normalizeTrackMiddleware,
	PlaybackMode,
	type AudioFilter,
	type ForwardHealthStatus,
	type LoopMode,
	type PlayerOptions,
	type PlayerSession,
	type PlayOptions,
	type ProgressBarOptions,
	type SaveOptions,
	type SaveVideoOptions,
	type SearchOptions,
	type SearchResult,
	type SourcePlugin,
	type SourcePluginLike,
	type Track,
	type TrackMiddleware,
	type TrackRequester,
	type VoiceChannel,
} from "../types";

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

function isRequester(value: unknown): value is TrackRequester {
	return (typeof value === "string" && Boolean(value.trim())) || (value !== null && typeof value === "object");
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
	private readonly trackMiddlewares: TrackMiddleware[];
	private readonly attachedExtensions = new Map<string, any>();
	private readonly warnedDeprecations = new Set<string>();

	public constructor(
		guildId: string,
		options: PlayerOptions = {},
		private readonly host: PlayerHost,
	) {
		super();
		this._id = guildId;
		this.options = {
			leaveOnEnd: true,
			leaveOnEmpty: true,
			pauseOnEmpty: false,
			leaveTimeout: 100_000,
			volume: 100,
			quality: "high",
			extractorTimeout: 50_000,
			selfDeaf: true,
			selfMute: false,
			group: "default",
			...options,
		};
		this.userdata = { ...(options.userdata ?? {}) };
		this.trackMiddlewares = normalizeTrackMiddleware(options.trackMiddleware);

		const c = this.host.controllers;
		c.queue.ensure(this._id);
		c.resolve.attach(this._id, this.trackMiddlewares);
		const audioSlot = c.audio.ensure(this._id, {
			volume: this.options.volume,
			loudness: this.options.loudnessNormalization,
		});
		c.connections.attach(this._id, {
			audioPlayer: audioSlot.audioPlayer,
			options: this.options,
		});
		c.presence.attach(this._id, this.options);
		c.stream.ensure(this._id, {
			ffmpegPath: this.options.ffmpegPath,
			initialFilters: this.options.filters,
		});
		c.play.ensure(this._id);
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
	public get previousTracks(): Track[] {
		return this.queue.previousTracks;
	}
	public get isDestroyed(): boolean {
		return this._destroyed;
	}
	/** @deprecated Use `isDestroyed` instead. */
	public get destroyed(): boolean {
		this.warnDeprecated("Player.destroyed", "Use player.isDestroyed instead.");
		return this._destroyed;
	}
	/** @deprecated Use `queue.currentTrack` instead. */
	public get currentTrack(): Track | null {
		this.warnDeprecated("Player.currentTrack", "Use player.queue.currentTrack instead.");
		return this.queue.currentTrack;
	}
	/** @deprecated Use `host.controllers.audio` or `audioPlayer` instead. */
	public get currentResource(): AudioResource | null {
		this.warnDeprecated("Player.currentResource", "Use audioPlayer state or audio controller instead.");
		return this.host.controllers.audio.get(this._id)?.activeResource ?? null;
	}
	/** @deprecated Use `connection` and `getWebAudioSubscribers()` instead. */
	public get connections(): Array<VoiceConnection | WebAudioConnection> {
		this.warnDeprecated("Player.connections", "Use player.connection and player.getWebAudioSubscribers() instead.");
		const discord = this.connection;
		return [...(discord ? [discord] : []), ...this.getWebAudioSubscribers()];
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
	public get isPaused(): boolean {
		return this.host.controllers.play.isPaused(this._id);
	}
	public get isPlaying(): boolean {
		return Boolean(this.host.controllers.queue.get(this._id)?.currentTrack && !this.isPaused);
	}
	/** @deprecated Use `Boolean(player.queue.currentTrack?.isLive)` instead. */
	public get isLive(): boolean {
		this.warnDeprecated("Player.isLive", "Use Boolean(player.queue.currentTrack?.isLive) instead.");
		return Boolean(this.queue.currentTrack?.isLive);
	}
	/** @deprecated Use `!player.isPlaying && !player.isPaused && !player.queue.currentTrack` instead. */
	public get isIdle(): boolean {
		this.warnDeprecated("Player.isIdle", "Use !player.isPlaying && !player.isPaused && !player.queue.currentTrack instead.");
		return !this.isPlaying && !this.isPaused && !this.queue.currentTrack;
	}
	/** @deprecated Use `player.audioPlayer?.state.status === "buffering"` instead. */
	public get isBuffering(): boolean {
		this.warnDeprecated("Player.isBuffering", 'Use player.audioPlayer?.state.status === "buffering" instead.');
		return this.audioPlayer?.state?.status === "buffering";
	}
	/** @deprecated Use `player.queue.previousTracks.at(-1) ?? null` instead. */
	public get previousTrack(): Track | null {
		this.warnDeprecated("Player.previousTrack", "Use player.queue.previousTracks.at(-1) ?? null instead.");
		return this.queue.previousTracks.at(-1) ?? null;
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
	public get volume(): number {
		return this.host.controllers.audio.get(this._id)?.volume ?? this.options.volume ?? 100;
	}
	public get audioPlayer(): AudioPlayer | undefined {
		return this.host.controllers.audio.getAudioPlayer(this._id);
	}
	public get connection(): VoiceConnection | null {
		return this.host.controllers.connections.getDiscordConnection(this._id);
	}
	public get playbackMode(): PlaybackMode {
		return this.host.controllers.play.getMode(this._id);
	}

	public get queue() {
		const qCtrl = this.host.controllers.queue;
		const id = this._id;
		const entry = () => qCtrl.ensure(id);
		const bus = this.host.bus;
		const warn = this.warnDeprecated.bind(this);
		const MAX_QUEUE_SIZE = 1000;
		const MAX_HISTORY_SIZE = 200;
		const bump = (e = entry(), clearWillNext = true) => {
			e.version++;
			if (clearWillNext && e.tracks.length > 0 && e.willNext) {
				e.willNext = null;
			}
			bus.emit(id, "queue.changed", {
				size: e.tracks.length,
				currentTrack: e.currentTrack,
				loopMode: e.loopMode,
				autoPlay: e.autoPlay,
				version: e.version,
			});
		};
		const pushHistory = (e: ReturnType<typeof entry>, track: Track | null) => {
			if (!track) return;
			e.history.push(track);
			if (e.history.length > MAX_HISTORY_SIZE) {
				e.history.splice(0, e.history.length - MAX_HISTORY_SIZE);
			}
		};
		const normalizeLoopMode = (mode: LoopMode | number): LoopMode => {
			if (typeof mode === "number") {
				switch (mode) {
					case 0:
						return "off";
					case 1:
						return "track";
					case 2:
						return "queue";
					default:
						return "off";
				}
			}
			return mode === "track" || mode === "queue" ? mode : "off";
		};
		const applyLoop = (mode: LoopMode | number): LoopMode => {
			const e = entry();
			const normalized = normalizeLoopMode(mode);
			if (normalized !== e.loopMode) {
				e.loopMode = normalized;
				e.willNext = null;
				bump(e);
			}
			return e.loopMode;
		};
		const findIndex = (identifier: string | Track): number => {
			const tracks = entry().tracks;
			if (typeof identifier === "string") {
				return tracks.findIndex((track) => track.id === identifier || track.url === identifier);
			}
			return tracks.findIndex(
				(track) =>
					(track.id !== undefined && identifier.id !== undefined && track.id === identifier.id) ||
					(track.url !== undefined && identifier.url !== undefined && track.url === identifier.url),
			);
		};
		return {
			get tracks() {
				return entry().tracks;
			},
			get currentTrack() {
				return entry().currentTrack;
			},
			get current() {
				return entry().currentTrack;
			},
			get previousTracks() {
				return entry().history.slice();
			},
			get relatedTracks() {
				return entry().related.slice();
			},
			get willNext() {
				return entry().willNext;
			},
			get loopMode() {
				return entry().loopMode;
			},
			get autoPlay() {
				return entry().autoPlay;
			},
			set autoPlay(v: boolean) {
				qCtrl.setAutoPlay(id, Boolean(v));
			},
			get size() {
				return entry().tracks.length;
			},
			get isEmpty() {
				return entry().tracks.length === 0;
			},
			add: (track: Track) => bus.exec("queue.add", { playerId: id, track, alreadyPlaying: true }),
			insert: (track: Track, index?: number) => bus.exec("queue.insert", { playerId: id, track, index }),
			remove: (index: number) => bus.value<Track | null>("queue.remove", { playerId: id, index }),
			clear: () => bus.exec("queue.clear", { playerId: id }),
			shuffle: () => bus.exec("queue.shuffle", { playerId: id }),
			autoPlayEnabled: () => entry().autoPlay,

			/** @deprecated Use `player.queue.previousTracks` instead. */
			get history(): Track[] {
				warn("player.queue.history", "Use player.queue.previousTracks instead.");
				return entry().history.slice();
			},
			/** @deprecated Use `player.queue.relatedTracks` instead. */
			get related(): Track[] {
				warn("player.queue.related", "Use player.queue.relatedTracks instead.");
				return entry().related.slice();
			},
			/** @deprecated Use `player.queue.loopMode === "track" ? player.queue.currentTrack : player.queue.tracks[0] ?? null` instead. */
			get nextTrack(): Track | null {
				warn(
					"player.queue.nextTrack",
					'Use player.queue.loopMode === "track" ? player.queue.currentTrack : player.queue.tracks[0] ?? null instead.',
				);
				const e = entry();
				if (e.loopMode === "track" && e.currentTrack) return e.currentTrack;
				return e.tracks[0] ?? null;
			},
			/** @deprecated Use `player.queue.previousTracks.length` instead. */
			get previousTracksCount(): number {
				warn("player.queue.previousTracksCount", "Use player.queue.previousTracks.length instead.");
				return entry().history.length;
			},
			/** @deprecated Use `player.queue.tracks.slice()` instead. */
			get tracksList(): Track[] {
				warn("player.queue.tracksList", "Use player.queue.tracks.slice() instead.");
				return entry().tracks.slice();
			},
			/** @deprecated Use `player.queue.tracks.at(-1) ?? null` instead. */
			get lastTrack(): Track | null {
				warn("player.queue.lastTrack", "Use player.queue.tracks.at(-1) ?? null instead.");
				return entry().tracks.at(-1) ?? null;
			},
			/** @deprecated Use `player.play(tracks)` or `player.queue.add(track)` instead. */
			addMultiple: (tracks: Track[]): number => {
				warn("player.queue.addMultiple()", "Use player.play(tracks) or player.queue.add(track) instead.");
				const e = entry();
				if (e.tracks.length + tracks.length > MAX_QUEUE_SIZE) {
					throw new Error(`Adding ${tracks.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
				}
				e.tracks.push(...tracks);
				bump(e);
				if (tracks.length > 0) bus.emit(id, "queue.addList", { tracks });
				return e.tracks.length;
			},
			/** @deprecated Use `player.insertTracks(tracks, index)` instead. */
			insertMultiple: (tracks: Track[], index?: number): number => {
				warn("player.queue.insertMultiple()", "Use player.insertTracks(tracks, index) instead.");
				const e = entry();
				if (!Array.isArray(tracks) || tracks.length === 0) return e.tracks.length;
				if (e.tracks.length + tracks.length > MAX_QUEUE_SIZE) {
					throw new Error(`Inserting ${tracks.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
				}
				const rawIdx = index ?? e.tracks.length;
				const position = Number.isFinite(rawIdx) ? Math.max(0, Math.min(Math.floor(rawIdx), e.tracks.length)) : e.tracks.length;
				e.tracks.splice(position, 0, ...tracks);
				bump(e);
				bus.emit(id, "queue.addList", { tracks });
				return e.tracks.length;
			},
			/** @deprecated Use `player.queue.remove(index)` instead. */
			removeMultiple: (indices: number[]): Track[] => {
				warn("player.queue.removeMultiple()", "Use player.queue.remove(index) instead.");
				const e = entry();
				const sorted = [...new Set(indices)].sort((a, b) => b - a);
				const removed: Track[] = [];
				for (const index of sorted) {
					if (Number.isInteger(index) && index >= 0 && index < e.tracks.length) {
						const [track] = e.tracks.splice(index, 1);
						if (track) {
							removed.unshift(track);
							bus.emit(id, "queue.remove", { track, index });
						}
					}
				}
				if (removed.length) bump(e);
				return removed;
			},
			/** @deprecated Use `player.queue.remove(index)` instead. */
			removeWhere: (predicate: (track: Track, index: number) => boolean): Track[] => {
				warn("player.queue.removeWhere()", "Use player.queue.remove(index) instead.");
				const e = entry();
				const removed: Track[] = [];
				for (let i = e.tracks.length - 1; i >= 0; i--) {
					if (predicate(e.tracks[i], i)) {
						const [track] = e.tracks.splice(i, 1);
						if (track) removed.unshift(track);
					}
				}
				if (removed.length) bump(e);
				return removed;
			},
			/** @deprecated Use `player.skip()` or `player.playNext()` instead. */
			next: (ignoreLoop = false): Track | null => {
				warn("player.queue.next()", "Use player.skip() or player.playNext() instead.");
				const e = entry();
				if (e.currentTrack && e.loopMode === "track" && !ignoreLoop) {
					bump(e);
					return e.currentTrack;
				}
				pushHistory(e, e.currentTrack);
				let next = e.tracks.shift() ?? null;
				if (!next && e.loopMode === "queue" && !ignoreLoop) {
					next = e.history.shift() ?? null;
				}
				if (!next && e.loopMode === "track" && ignoreLoop) {
					e.currentTrack = null;
					bump(e);
					return null;
				}
				e.currentTrack = next;
				bump(e);
				return next;
			},
			/** @deprecated Internal queue rollback helper; no longer needed. */
			restoreNext: (previousCurrent: Track | null, nextTrack: Track | null): void => {
				warn("player.queue.restoreNext()", "Internal queue rollback helper is no longer needed.");
				const e = entry();
				if (e.currentTrack === previousCurrent) return;
				if (e.currentTrack !== nextTrack) return;
				if (nextTrack) e.tracks.unshift(nextTrack);
				e.currentTrack = previousCurrent;
				if (previousCurrent && e.history.at(-1) === previousCurrent) e.history.pop();
				bump(e);
			},
			/** @deprecated Use `player.previous()` instead. */
			previous: (): Track | null => {
				warn("player.queue.previous()", "Use player.previous() instead.");
				const e = entry();
				const previous = e.history.pop() ?? null;
				if (!previous) return null;
				if (e.currentTrack) e.tracks.unshift(e.currentTrack);
				e.currentTrack = previous;
				bump(e);
				return previous;
			},
			/** @deprecated Use `player.previous()` instead. */
			jumpToHistory: (stepsBack: number): Track | null => {
				warn("player.queue.jumpToHistory()", "Use player.previous() instead.");
				const e = entry();
				if (stepsBack <= 0 || stepsBack > e.history.length) return null;
				const targetIndex = e.history.length - stepsBack;
				if (e.currentTrack) e.tracks.unshift(e.currentTrack);
				const tracksAfterTarget = e.history.splice(targetIndex + 1);
				e.currentTrack = e.history.pop() ?? null;
				for (let i = tracksAfterTarget.length - 1; i >= 0; i--) e.tracks.unshift(tracksAfterTarget[i]);
				bump(e);
				return e.currentTrack;
			},
			/** @deprecated Use `player.setLoop(mode)` instead. */
			setLoop: (mode: LoopMode | number): LoopMode => {
				warn("player.queue.setLoop()", "Use player.setLoop(mode) instead.");
				return applyLoop(mode);
			},
			/** @deprecated Use `player.setLoop(mode)` or `player.queue.loopMode` instead. */
			loop: (mode?: LoopMode | number): LoopMode => {
				warn("player.queue.loop()", "Use player.setLoop(mode) or player.queue.loopMode instead.");
				return mode === undefined ? entry().loopMode : applyLoop(mode);
			},
			/** @deprecated Use `player.queue.loopMode !== "off"` instead. */
			isLooping: (): boolean => {
				warn("player.queue.isLooping()", 'Use player.queue.loopMode !== "off" instead.');
				return entry().loopMode !== "off";
			},
			/** @deprecated Use `player.queue.loopMode` instead. */
			getLoopMode: (): LoopMode => {
				warn("player.queue.getLoopMode()", "Use player.queue.loopMode instead.");
				return entry().loopMode;
			},
			/** @deprecated Use `player.queue.autoPlay = enabled` or `player.setAutoPlay(enabled)` instead. */
			setAutoPlay: (enabled: boolean): boolean => {
				warn("player.queue.setAutoPlay()", "Use player.queue.autoPlay = enabled or player.setAutoPlay(enabled) instead.");
				return qCtrl.setAutoPlay(id, enabled);
			},
			/** @deprecated Manipulate `player.queue.tracks` or use `remove`/`insert` instead. */
			move: (fromIndex: number, toIndex: number): boolean => {
				warn("player.queue.move()", "Use player.queue.remove() and player.queue.insert() instead.");
				const e = entry();
				if (fromIndex < 0 || fromIndex >= e.tracks.length || toIndex < 0 || toIndex >= e.tracks.length) return false;
				if (fromIndex === toIndex) return true;
				const [track] = e.tracks.splice(fromIndex, 1);
				e.tracks.splice(toIndex, 0, track);
				bump(e);
				return true;
			},
			/** @deprecated Manipulate `player.queue.tracks` or use `remove`/`insert` instead. */
			swap: (indexA: number, indexB: number): boolean => {
				warn("player.queue.swap()", "Use player.queue.tracks or remove/insert instead.");
				const e = entry();
				if (indexA < 0 || indexA >= e.tracks.length || indexB < 0 || indexB >= e.tracks.length) return false;
				if (indexA === indexB) return true;
				[e.tracks[indexA], e.tracks[indexB]] = [e.tracks[indexB], e.tracks[indexA]];
				bump(e);
				return true;
			},
			/** @deprecated History is managed automatically by `QueueController`. */
			clearHistory: (): void => {
				warn("player.queue.clearHistory()", "History is managed automatically by QueueController.");
				const e = entry();
				e.history.length = 0;
				bump(e);
			},
			/** @deprecated Use `player.queue.clear()` or `player.stop()` instead. */
			reset: (): void => {
				warn("player.queue.reset()", "Use player.queue.clear() or player.stop() instead.");
				const e = entry();
				e.tracks.length = 0;
				e.history.length = 0;
				e.currentTrack = null;
				e.willNext = null;
				e.related.length = 0;
				e.loopMode = "off";
				e.autoPlay = false;
				bump(e);
			},
			/** @deprecated Use `player.queue.tracks.slice()` instead. */
			snapshot: (): Track[] => {
				warn("player.queue.snapshot()", "Use player.queue.tracks.slice() instead.");
				return entry().tracks.slice();
			},
			/** @deprecated Use `player.queue.tracks.slice()` instead. */
			getTracks: (): Track[] => {
				warn("player.queue.getTracks()", "Use player.queue.tracks.slice() instead.");
				return entry().tracks.slice();
			},
			/** @deprecated Use `player.queue.tracks[index] ?? null` instead. */
			getTrack: (index: number): Track | null => {
				warn("player.queue.getTrack()", "Use player.queue.tracks[index] ?? null instead.");
				return entry().tracks[index] ?? null;
			},
			/** @deprecated Use `player.queue.tracks.filter(predicate)` instead. */
			findTracks: (predicate: (track: Track) => boolean): Track[] => {
				warn("player.queue.findTracks()", "Use player.queue.tracks.filter(predicate) instead.");
				return entry().tracks.filter(predicate);
			},
			/** @deprecated Use `player.queue.tracks.findIndex(...)` instead. */
			indexOf: (identifier: string | Track): number => {
				warn("player.queue.indexOf()", "Use player.queue.tracks.findIndex(...) instead.");
				return findIndex(identifier);
			},
			/** @deprecated Use `player.queue.tracks.some(...)` instead. */
			has: (identifier: string | Track): boolean => {
				warn("player.queue.has()", "Use player.queue.tracks.some(...) instead.");
				return findIndex(identifier) !== -1;
			},
			/** @deprecated Managed automatically by playback flows. */
			setCurrent: (track: Track | null): void => {
				warn("player.queue.setCurrent()", "Current track is managed automatically by playback flows.");
				const e = entry();
				e.currentTrack = track;
				bump(e);
			},
			/** @deprecated Managed automatically by playback flows. */
			setCurrentTrack: (track: Track | null): void => {
				warn("player.queue.setCurrentTrack()", "Current track is managed automatically by playback flows.");
				const e = entry();
				e.currentTrack = track;
				bump(e);
			},
			/** @deprecated Use `player.setWillNext(track)` instead. */
			setWillNext: (track: Track | null): void => {
				warn("player.queue.setWillNext()", "Use player.setWillNext(track) instead.");
				const e = entry();
				e.willNext = track;
				bump(e, false);
			},
			/** @deprecated Use `player.setWillNext(null)` instead. */
			clearWillNext: (): void => {
				warn("player.queue.clearWillNext()", "Use player.setWillNext(null) instead.");
				const e = entry();
				e.willNext = null;
				bump(e, false);
			},
			/** @deprecated Use `player.queue.willNext` or `player.setWillNext(track)` instead. */
			willNextTrack: (track?: Track): Track | null => {
				warn("player.queue.willNextTrack()", "Use player.queue.willNext or player.setWillNext(track) instead.");
				const e = entry();
				if (track !== undefined) {
					e.willNext = track;
					bump(e, false);
				}
				return e.willNext;
			},
			/** @deprecated Managed via `queue.addRelated` bus operation. */
			setRelated: (tracks: Track[]): void => {
				warn("player.queue.setRelated()", "Related tracks are managed via queue.addRelated.");
				const e = entry();
				e.related = tracks.slice();
				bump(e);
			},
			/** @deprecated Use `player.queue.relatedTracks` instead. */
			relatedTracksState: (tracks?: Track[]): Track[] => {
				warn("player.queue.relatedTracksState()", "Use player.queue.relatedTracks instead.");
				const e = entry();
				if (tracks !== undefined) {
					e.related = tracks.slice();
					bump(e);
				}
				return e.related.slice();
			},
			/** @deprecated Use `player.getSerializableState()` instead. */
			toJSON: (): object => {
				warn("player.queue.toJSON()", "Use player.getSerializableState() instead.");
				const e = entry();
				return {
					tracks: e.tracks.slice(),
					current: e.currentTrack,
					history: e.history.slice(),
					size: e.tracks.length,
					loopMode: e.loopMode,
					autoPlay: e.autoPlay,
					willNext: e.willNext,
					relatedTracks: e.related.slice(),
				};
			},
			/** @deprecated Use `player.restoreState(session)` instead. */
			fromJSON: (state: any): void => {
				warn("player.queue.fromJSON()", "Use player.restoreState(session) instead.");
				if (!state || typeof state !== "object") throw new TypeError("Invalid queue state");
				const e = entry();
				const tracks =
					Array.isArray(state.tracks) ?
						state.tracks.filter((track: unknown): track is Track => !!track && typeof track === "object")
					:	[];
				const history =
					Array.isArray(state.history) ?
						state.history.filter((track: unknown): track is Track => !!track && typeof track === "object")
					:	[];
				e.tracks = tracks.slice(0, MAX_QUEUE_SIZE);
				e.history = history.slice(-MAX_HISTORY_SIZE);
				e.currentTrack =
					state.current && typeof state.current === "object" ? state.current
					: state.currentTrack && typeof state.currentTrack === "object" ? state.currentTrack
					: null;
				e.willNext = state.willNext && typeof state.willNext === "object" ? state.willNext : null;
				e.related =
					Array.isArray(state.relatedTracks) ?
						state.relatedTracks
							.filter((track: unknown): track is Track => !!track && typeof track === "object")
							.slice(0, MAX_QUEUE_SIZE)
					:	[];
				e.loopMode =
					state.loopMode === "off" || state.loopMode === "track" || state.loopMode === "queue" ? state.loopMode : "off";
				e.autoPlay = state.autoPlay === true;
				bump(e);
			},
		};
	}

	/**
	 * Audio filters of this player (same shape as `queue`). Every change runs the `filter.apply` flow: the set is updated
	 * and, if audio is playing and the set changed, the stream is rebuilt at the current position.
	 */
	public get filter() {
		const stream = this.host.controllers.stream;
		const id = this._id;
		const warn = this.warnDeprecated.bind(this);
		const run = async (
			action: "add" | "remove" | "set" | "clear",
			extra: Record<string, unknown> = {},
			apply = true,
		): Promise<AudioFilter[]> => {
			if (this._destroyed) throw new Error("Player has been destroyed");
			try {
				const state = await this.host.flows.run(
					"filter.apply",
					{ playerId: id, player: this.handle(), action, reposition: apply, ...extra },
					{ playerId: id },
				);
				return (state?.filters as AudioFilter[] | undefined) ?? stream.getFilters(id);
			} catch (err) {
				if (isBusExecError(err) && (err.code === "LANE_REPLACED" || err.code === "ABORTED")) {
					return stream.getFilters(id);
				}
				throw err;
			}
		};
		return {
			get active(): AudioFilter[] {
				return stream.getFilters(id);
			},
			get size(): number {
				return stream.getFilters(id).length;
			},
			get isEmpty(): boolean {
				return stream.getFilters(id).length === 0;
			},
			/** The ffmpeg `-af` string built from the active filters. */
			get string(): string {
				return stream.getFilterString(id);
			},
			has: (name: string): boolean => stream.getFilters(id).some((f) => f.name === name),
			get: (name: string): AudioFilter | undefined => stream.getFilters(id).find((f) => f.name === name),
			/** Names of the predefined filters. */
			available: (): string[] => Object.keys(PREDEFINED_FILTERS),
			/** `apply: false` only changes the set (heard from the next track / seek). */
			add: (filter: string | AudioFilter, options: { apply?: boolean } = {}) => run("add", { filter }, options.apply !== false),
			remove: (name: string, options: { apply?: boolean } = {}) => run("remove", { name }, options.apply !== false),
			set: (filters: Array<string | AudioFilter>, options: { apply?: boolean } = {}) =>
				run("set", { filters }, options.apply !== false),
			clear: (options: { apply?: boolean } = {}) => run("clear", {}, options.apply !== false),
			toggle: (filter: string | AudioFilter, options: { apply?: boolean } = {}) => {
				const name = typeof filter === "string" ? filter : filter.name;
				return stream.getFilters(id).some((f) => f.name === name) ?
						run("remove", { name }, options.apply !== false)
					:	run("add", { filter }, options.apply !== false);
			},

			/** @deprecated Use `player.filter.string` instead. */
			getFilterString: (): string => {
				warn("player.filter.getFilterString()", "Use player.filter.string instead.");
				return stream.getFilterString(id);
			},
			/** @deprecated Use `player.filter.active` instead. */
			getActiveFilters: (): AudioFilter[] => {
				warn("player.filter.getActiveFilters()", "Use player.filter.active instead.");
				return stream.getFilters(id);
			},
			/** @deprecated Use `player.filter.has(name)` instead. */
			hasFilter: (filterName: string): boolean => {
				warn("player.filter.hasFilter()", "Use player.filter.has(name) instead.");
				return stream.getFilters(id).some((f) => f.name === filterName);
			},
			/** @deprecated Use `player.filter.available()` or `PREDEFINED_FILTERS` instead. */
			getAvailableFilters: (): AudioFilter[] => {
				warn("player.filter.getAvailableFilters()", "Use player.filter.available() or PREDEFINED_FILTERS instead.");
				return Object.values(PREDEFINED_FILTERS);
			},
			/** @deprecated Filter `Object.values(PREDEFINED_FILTERS)` by `category` instead. */
			getFiltersByCategory: (category: string): AudioFilter[] => {
				warn("player.filter.getFiltersByCategory()", "Filter Object.values(PREDEFINED_FILTERS) by category instead.");
				return Object.values(PREDEFINED_FILTERS).filter((filter) => filter.category === category);
			},
			/** @deprecated Use `player.filter.remove(name)` instead. */
			removeFilter: async (filterName: string): Promise<boolean> => {
				warn("player.filter.removeFilter()", "Use player.filter.remove(name) instead.");
				if (!stream.getFilters(id).some((f) => f.name === filterName)) return false;
				await run("remove", { name: filterName }, true);
				return true;
			},
			/** @deprecated Use `player.filter.clear()` instead. */
			clearAll: async (): Promise<boolean> => {
				warn("player.filter.clearAll()", "Use player.filter.clear() instead.");
				await run("clear", {}, true);
				return true;
			},
			/** @deprecated Use `player.filter.clear()` instead. */
			clearFilters: async (): Promise<boolean> => {
				warn("player.filter.clearFilters()", "Use player.filter.clear() instead.");
				await run("clear", {}, true);
				return true;
			},
		};
	}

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

	private resolvePlayOptions(optionsOrRequestedBy?: PlayOptions | TrackRequester): PlayOptions {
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
		return optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as TrackRequester } : {};
	}

	private async runEnqueueFlow(
		flowName: "play.request" | "play.next",
		query: string | Track | Track[],
		optionsOrRequestedBy?: PlayOptions | TrackRequester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[];
		requestedBy?: TrackRequester;
		player: Player;
	}> {
		if (this._destroyed) throw new Error("Player has been destroyed");
		const options = this.resolvePlayOptions(optionsOrRequestedBy);
		const state = await this.host.flows.run(
			flowName,
			{
				playerId: this._id,
				player: this.handle(),
				query,
				requestedBy: options.requestedBy,
				options,
			},
			{ playerId: this._id, signal: options.signal },
		);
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
		query: string | Track | Track[] | SearchResult | AudioResource | null,
		optionsOrRequestedBy?: PlayOptions | TrackRequester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[] | SearchResult | AudioResource | null;
		requestedBy?: TrackRequester;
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
				const qEntry = this.host.controllers.queue.ensure(this._id);
				const target = qEntry.currentTrack ?? (await this.host.bus.value<Track | null>("next.pick", { playerId: this._id }));
				if (!target) {
					return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
				}
				const position = qEntry.restoredPosition ?? 0;
				qEntry.restoredPosition = undefined;
				await this.host.flows.run(
					"play.start",
					{ playerId: this._id, player: this.handle(), track: target, ...(position > 0 ? { position } : {}) },
					{ playerId: this._id, signal: options.signal },
				);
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
			const resource = query as AudioResource;
			const track = normalizeTrackMetadata(resource, resource.metadata, options.requestedBy);
			resource.metadata = track;
			this.host.controllers.queue.ensure(this._id).currentTrack = track;
			await this.host.bus.exec(
				"audio.play",
				{ playerId: this._id, resource, track },
				{ playerId: this._id, signal: options.signal },
			);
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
		optionsOrRequestedBy?: PlayOptions | TrackRequester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[] | null;
		requestedBy?: TrackRequester;
		player: Player;
	}> {
		if (query === undefined || query === null) {
			const options = this.resolvePlayOptions(optionsOrRequestedBy);
			const next = await this.host.bus.value<Track | null>("next.pick", { playerId: this._id });
			if (!next) {
				return { track: null, tracks: [], query: null, requestedBy: options.requestedBy, player: this };
			}
			await this.host.bus.exec("play.clearPause", { playerId: this._id });
			await this.host.flows.run(
				"play.start",
				{ playerId: this._id, player: this.handle(), track: next },
				{ playerId: this._id, signal: options.signal },
			);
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

	public async pause(): Promise<boolean> {
		if (this._destroyed) return false;
		return Boolean(await this.host.bus.value("play.pause", { playerId: this._id }));
	}

	public async resume(): Promise<boolean> {
		return Boolean(await this.host.bus.value("play.resume", { playerId: this._id }));
	}

	public async stop(): Promise<boolean> {
		await this.host.bus.exec("play.stop", { playerId: this._id, clearQueue: true });
		return true;
	}

	public async skip(
		indexOrOptions?: number | { index?: number; signal?: AbortSignal },
		maybeOptions?: { signal?: AbortSignal },
	): Promise<Track | null> {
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
				{ playerId: this._id, signal },
			)) ?? null
		);
	}

	public async previous(): Promise<Track | null> {
		return (await this.host.bus.value<Track | null>("previous", { playerId: this._id, player: this.handle() })) ?? null;
	}

	public async seek(position: number): Promise<boolean> {
		if (this._destroyed) return false;
		try {
			const state = await this.host.flows.run(
				"seek",
				{ playerId: this._id, player: this.handle(), position },
				{ playerId: this._id },
			);
			return Boolean(state?.ok);
		} catch (err) {
			if (isBusExecError(err) && (err.code === "LANE_REPLACED" || err.code === "ABORTED")) return false;
			throw err;
		}
	}

	public setVolume(volume: number): boolean {
		return this.host.controllers.audio.setVolume(this._id, volume);
	}

	public async loop(mode?: LoopMode): Promise<LoopMode> {
		if (mode === undefined) return this.queue.loopMode;
		return (await this.host.bus.value<LoopMode>("queue.loop", { playerId: this._id, mode })) ?? mode;
	}

	public autoPlay(enabled?: boolean): boolean {
		if (enabled !== undefined) {
			this.queue.autoPlay = enabled;
		}
		return this.queue.autoPlay;
	}

	public async shuffle(): Promise<void> {
		await this.host.bus.exec("queue.shuffle", { playerId: this._id });
	}

	public async insert(query: string | Track | Track[], index = 0, requestedBy?: TrackRequester): Promise<number> {
		if (typeof query === "string") {
			const res = await this.search(query, { requestedBy });
			const first = res.tracks[0];
			if (!first) return this.queue.size;
			return (await this.host.bus.value<number>("queue.insert", { playerId: this._id, track: first, index })) ?? this.queue.size;
		}
		if (Array.isArray(query)) {
			const tracks = query.map((t) => (requestedBy !== undefined && !t.requestedBy ? { ...t, requestedBy } : t));
			if (tracks.length === 0) return this.queue.size;
			return (await this.host.bus.value<number>("queue.insert", { playerId: this._id, tracks, index })) ?? this.queue.size;
		}
		const track = requestedBy !== undefined && !query.requestedBy ? { ...query, requestedBy } : query;
		return (await this.host.bus.value<number>("queue.insert", { playerId: this._id, track, index })) ?? this.queue.size;
	}

	public async remove(index: number): Promise<Track | null> {
		return (await this.host.bus.value<Track | null>("queue.remove", { playerId: this._id, index })) ?? null;
	}

	public async clearQueue(): Promise<void> {
		await this.host.bus.exec("queue.clear", { playerId: this._id });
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
			{ playerId: this._id },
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

	public async disconnect(): Promise<void> {
		await this.host.bus.exec("conn.destroy", { playerId: this._id });
	}

	public async disconnectWebAudio(id: string): Promise<boolean> {
		await this.host.bus.exec("conn.destroy", { playerId: this._id, id });
		return true;
	}

	public getWebAudioSubscribers(): WebAudioConnection[] {
		return this.host.controllers.connections.getWebAudioConnections(this._id);
	}

	public async search(query: string, optionsOrRequestedBy?: SearchOptions | TrackRequester): Promise<SearchResult> {
		const options: SearchOptions =
			(
				optionsOrRequestedBy &&
				typeof optionsOrRequestedBy === "object" &&
				("plugin" in optionsOrRequestedBy || "signal" in optionsOrRequestedBy || "requestedBy" in optionsOrRequestedBy)
			) ?
				(optionsOrRequestedBy as SearchOptions)
			: optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as TrackRequester }
			: {};
		const res = await this.host.bus.value<SearchResult>(
			"search.resolve",
			{ playerId: this._id, query, requestedBy: options.requestedBy, options },
			{ playerId: this._id, mode: "first", signal: options.signal },
		);
		return res ?? { tracks: [], query };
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
		const entry = this.host.controllers.queue.ensure(this._id);
		entry.tracks = Array.isArray(session.queue) ? session.queue.slice() : [];
		entry.currentTrack = session.currentTrack ?? null;
		entry.restoredPosition = typeof session.position === "number" && session.position > 0 ? session.position : 0;
		entry.loopMode = session.loopMode ?? "off";
		entry.autoPlay = Boolean(session.autoPlay);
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
		return this.host.bus.value(
			"save.audio",
			{ playerId: this._id, track, options },
			{ playerId: this._id, signal: options.signal },
		);
	}

	public async saveVideo(track: Track, options: SaveVideoOptions = {}): Promise<any> {
		return this.host.bus.value(
			"save.video",
			{ playerId: this._id, track, options },
			{ playerId: this._id, signal: options.signal },
		);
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
		return Boolean(await this.host.bus.value("forward.subscribe", { followerId: this._id, leaderId }, { playerId: this._id }));
	}

	public async unsubscribeForward(reason?: string): Promise<void> {
		await this.host.bus.exec("forward.unsubscribe", { followerId: this._id, reason }, { playerId: this._id });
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
		await this.host.bus.exec("remote.exit", { playerId: this._id }, { playerId: this._id });
	}

	public async destroy(): Promise<void> {
		if (this._destroyed) return;
		this._destroyed = true;
		this.host.bus.abortPlayer(this._id);
		for (const name of [...this.attachedExtensions.keys()]) {
			await this.detachExtension(name).catch(() => {});
		}
		await this.host.flows.run("player.destroy", { playerId: this._id }, { playerId: this._id }).catch(() => {});
		this.host.controllers.detachPlayer(this._id);
		this.host.onPlayerDestroyed(this._id);
		this.removeAllListeners();
	}
}
