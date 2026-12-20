import { EventEmitter } from "node:events";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { Bus } from "../bus";
import type { ControllerSet, PlayerHandle } from "../controllers";
import type { FlowRegistry } from "../flows";
import type { WebAudioConnection } from "../output/WebAudioConnection";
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
	id: string;
	connection: WebAudioConnection;
	name?: string;
}

export function assertVoiceChannel(channel: unknown): asserts channel is VoiceChannel {
	if (!channel || typeof channel !== "object" || typeof (channel as any).id !== "string" || !(channel as any).guild) {
		throw new TypeError("Invalid voice channel");
	}
}

function formatMs(ms: number, compact = false): string {
	if (!Number.isFinite(ms) || ms < 0) return compact ? "0:00" : "00:00";
	const totalSec = Math.floor(ms / 1000);
	const hours = Math.floor(totalSec / 3600);
	const mins = Math.floor((totalSec % 3600) / 60);
	const secs = totalSec % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
	return `${compact ? mins : pad(mins)}:${pad(secs)}`;
}

export interface PlayerHost {
	readonly bus: Bus;
	readonly flows: FlowRegistry;
	readonly controllers: ControllerSet;
	onPlayerIdChange(oldId: string, newId: string, player: Player): void;
	onPlayerDestroyed(playerId: string): void;
}

/**
 * Thin facade over `Bus`, `FlowRegistry`, and `ControllerSet`.
 */
export class Player extends EventEmitter {
	private _id: string;
	public readonly options: PlayerOptions;
	public readonly userdata: Record<string, any>;
	private destroyed = false;
	private readonly trackMiddlewares: TrackMiddleware[];
	private readonly attachedExtensions = new Map<string, any>();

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
			leaveTimeout: 30_000,
			volume: 100,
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
		return this.destroyed;
	}
	public get isPaused(): boolean {
		return this.host.controllers.play.isPaused(this._id);
	}
	public get isPlaying(): boolean {
		return Boolean(this.host.controllers.queue.get(this._id)?.currentTrack && !this.isPaused);
	}
	public get hasFilters(): boolean {
		return this.host.controllers.stream.hasFilters(this._id);
	}
	public get filters(): AudioFilter[] {
		return this.host.controllers.stream.getFilters(this._id);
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
		};
	}

	/** @internal state handed to flows (`state.player`). */
	public handle(): PlayerHandle {
		return {
			id: this._id,
			options: this.options,
			hasFilters: this.hasFilters,
			volume: this.volume,
			isPaused: this.isPaused,
			isPlaying: this.isPlaying,
			audioPlayer: this.audioPlayer,
			trackMiddleware: this.trackMiddlewares,
		};
	}

	public async play(
		query: string | Track | Track[],
		optionsOrRequestedBy?: PlayOptions | TrackRequester,
	): Promise<{
		track: Track | null;
		tracks: Track[];
		query: string | Track | Track[];
		requestedBy?: TrackRequester;
		player: Player;
	}> {
		if (this.destroyed) throw new Error("Player has been destroyed");
		const options: PlayOptions =
			(
				optionsOrRequestedBy &&
				typeof optionsOrRequestedBy === "object" &&
				("requestedBy" in optionsOrRequestedBy ||
					"voiceChannel" in optionsOrRequestedBy ||
					"plugin" in optionsOrRequestedBy ||
					"signal" in optionsOrRequestedBy)
			) ?
				(optionsOrRequestedBy as PlayOptions)
			: optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as TrackRequester }
			: {};

		const state = await this.host.flows.run(
			"play.request",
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

	public async playNext(): Promise<boolean> {
		const next = await this.host.bus.value<Track | null>("next.pick", { playerId: this._id });
		if (!next) return false;
		await this.host.flows.run("play.start", { playerId: this._id, player: this.handle(), track: next }, { playerId: this._id });
		return true;
	}

	public async pause(): Promise<boolean> {
		return Boolean(await this.host.bus.value("play.pause", { playerId: this._id }));
	}

	public async resume(): Promise<boolean> {
		return Boolean(await this.host.bus.value("play.resume", { playerId: this._id }));
	}

	public async stop(): Promise<boolean> {
		await this.host.bus.exec("play.stop", { playerId: this._id, clearQueue: true });
		return true;
	}

	public async skip(): Promise<Track | null> {
		return (await this.host.bus.value<Track | null>("skip", { playerId: this._id, player: this.handle() })) ?? null;
	}

	public async previous(): Promise<Track | null> {
		return (await this.host.bus.value<Track | null>("previous", { playerId: this._id, player: this.handle() })) ?? null;
	}

	public async seek(position: number): Promise<boolean> {
		const track = this.queue.currentTrack;
		if (!track || track.isLive) return false;
		const pos = Math.max(0, Math.floor(position));
		await this.host.flows.run(
			"stream.reposition",
			{ playerId: this._id, player: this.handle(), track, position: pos, reason: "seek" },
			{ playerId: this._id },
		);
		return true;
	}

	public setVolume(volume: number): boolean {
		return this.host.controllers.audio.setVolume(this._id, volume);
	}

	public async loop(mode: LoopMode): Promise<LoopMode> {
		return (await this.host.bus.value<LoopMode>("queue.loop", { playerId: this._id, mode })) ?? mode;
	}

	public async shuffle(): Promise<void> {
		await this.host.bus.exec("queue.shuffle", { playerId: this._id });
	}

	public async insert(track: Track, index?: number): Promise<number> {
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
			return { id: state.connectionId ?? "webaudio", connection: channelOrWebAudio as WebAudioConnection, name: options?.name };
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

	public getTime(): { current: number; total: number; formattedCurrent: string; formattedTotal: string } {
		const audioSlot = this.host.controllers.audio.get(this._id);
		const current = this.host.controllers.audio.getPlaybackDurationMs(this._id);
		const total = audioSlot?.activeTrack?.duration ?? this.queue.currentTrack?.duration ?? 0;
		return {
			current,
			total,
			formattedCurrent: formatMs(current),
			formattedTotal: formatMs(total),
		};
	}

	public getProgressBar(opts: ProgressBarOptions = {}): string {
		const { current, total } = this.getTime();
		const size = opts.size ?? 15;
		const barChar = opts.barChar ?? "▬";
		const progressChar = opts.progressChar ?? "🔘";
		const ratio = total > 0 ? Math.max(0, Math.min(1, current / total)) : 0;
		const idx = Math.min(size - 1, Math.floor(ratio * size));
		const bar = Array.from({ length: size }, (_, i) => (i === idx && !opts.hideProgressChar ? progressChar : barChar)).join("");
		const compact = opts.timeFormat === "compact";
		const timePart = opts.showTime !== false ? ` ${formatMs(current, compact)} / ${formatMs(total, compact)}` : "";
		const pctPart = opts.showPercentage ? ` (${Math.round(ratio * 100)}%)` : "";
		return `${bar}${timePart}${pctPart}`;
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
		entry.loopMode = session.loopMode ?? "off";
		entry.autoPlay = Boolean(session.autoPlay);
		if (typeof session.volume === "number") await this.setVolume(session.volume);
		if (session.userdata) Object.assign(this.userdata, session.userdata);
	}

	public saveSession(): PlayerSession {
		return this.getSerializableState();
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
		this._id = nextId;
		this.host.onPlayerIdChange(oldId, nextId, this);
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

	public async detachExtension(name: string): Promise<void> {
		const ext = this.attachedExtensions.get(name);
		if (!ext) return;
		this.attachedExtensions.delete(name);
		if (typeof ext.detach === "function") await ext.detach(this._id);
	}

	public setWillNext(track: Track | null): void {
		this.host.controllers.queue.ensure(this._id).willNext = track;
	}

	public async exitRemoteMode(): Promise<void> {
		await this.host.bus.exec("remote.exit", { playerId: this._id }, { playerId: this._id });
	}

	public async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		for (const name of [...this.attachedExtensions.keys()]) {
			await this.detachExtension(name).catch(() => {});
		}
		await this.host.flows.run("player.destroy", { playerId: this._id }, { playerId: this._id }).catch(() => {});
		this.host.controllers.detachPlayer(this._id);
		this.host.onPlayerDestroyed(this._id);
		this.removeAllListeners();
	}
}
