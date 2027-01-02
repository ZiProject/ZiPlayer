import { BaseExtension, Bus, Player, PlayerManager, Track } from "ziplayer";
import {
	extractISRC,
	extractPlatformIds,
	extractTrackIds,
	getPlaybackSpeed,
	getTrackKey,
	normalizeDuration,
	resolveTrackQuery,
} from "./metadata";
import { fetchFromProvider } from "./providers";
import { LyricsScheduler } from "./scheduler";
import { scoreResult } from "./scoring";
import type { LyricsFetchContext, LyricsOptions, LyricsPlayerBinding, LyricsProvider, LyricsResult } from "./types";

/**
 * Lyrics extension for ZiPlayer that provides automatic lyrics fetching and synchronization.
 */
export class lyricsExt extends BaseExtension {
	name = "lyricsExt";
	version = "1.0.0";
	/** Player given to the constructor (legacy form); attached once on `active()`. Not kept afterwards. */
	private pendingPlayer: Player | null = null;
	private readonly bindings = new Map<Player, LyricsPlayerBinding>();

	private options: LyricsOptions;
	private readonly scheduler: LyricsScheduler;
	private bus: Bus | null = null;
	private manager: PlayerManager | null = null;

	constructor(player: Player | null = null, opts?: Partial<LyricsOptions>) {
		super();
		this.pendingPlayer = player;
		this.options = {
			provider: "auto",
			includeSynced: true,
			autoFetchOnTrackStart: true,
			sanitizeTitle: true,
			maxLength: 32_000,
			...opts,
		} as LyricsOptions;
		this.scheduler = new LyricsScheduler(
			(p) => this.bindings.get(p),
			(msg) => this.debug(msg),
		);
	}

	active(busOrContext: any, manager?: PlayerManager): boolean {
		if (busOrContext && typeof busOrContext.on === "function") {
			this.bus = busOrContext as Bus;
			if (manager) this.manager = manager;
			this.attachPending();
			return true;
		}
		const player = (busOrContext?.player as Player | undefined) ?? this.takePending();
		const mgr = (busOrContext?.manager as PlayerManager | undefined) ?? manager;
		if (mgr) this.manager = mgr;
		if (!player) return false;
		this.attach(player.playerId, player);
		return true;
	}

	private takePending(): Player | null {
		const player = this.pendingPlayer;
		this.pendingPlayer = null;
		return player;
	}

	private attachPending(): void {
		const player = this.takePending();
		if (player) this.attach(player.playerId, player);
	}

	attach(playerId: string, player: Player): void {
		if (!this.options.autoFetchOnTrackStart || this.bindings.has(player)) return;

		this.debug(`Wiring track.started for guild=${player.guildId}`);
		const binding: LyricsPlayerBinding = { manager: this.manager ?? undefined, unsubscribers: [], busUnsubscribers: [] };
		this.bindings.set(player, binding);
		this.bindBusListeners(player, binding, player.playerId || playerId);

		if (typeof (player as any).on === "function") {
			const onPlayerIdChange = (nextId: string) => {
				if (this.bindings.get(player) !== binding) return;
				this.bindBusListeners(player, binding, nextId || player.playerId);
			};
			(player as any).on("playerIdChange", onPlayerIdChange);
			binding.unsubscribers.push(() => (player as any).off?.("playerIdChange", onPlayerIdChange));
		}
	}

	private bindBusListeners(player: Player, binding: LyricsPlayerBinding, playerId: string): void {
		for (const unsubscribe of binding.busUnsubscribers.splice(0)) unsubscribe();
		binding.busUnsubscribers.push(
			player.bus.on(
				"track.started",
				(payload: any) => {
					if (!payload?.track) return;
					const key = getTrackKey(payload.track);
					const sched = this.scheduler.get(player);
					if (sched && sched.trackKey === key) {
						const pos = Math.max(0, player.getTime?.().current ?? 0);
						const speed = getPlaybackSpeed(player.filter?.active);
						this.scheduler.sync(player, pos, speed);
						return;
					}
					this.scheduler.clear(player);
					if (binding.pendingFetchKey === key) return;
					void this.handleTrackStart(player, binding, payload.track);
				},
				{ playerId },
			),
			player.bus.on(
				"track.seeked",
				(payload: any) => {
					const pos = typeof payload?.position === "number" ? payload.position : (player.getTime?.().current ?? 0);
					const speed = getPlaybackSpeed(player.filter?.active);
					this.scheduler.sync(player, pos, speed);
				},
				{ playerId },
			),
			player.bus.on(
				"filter.applied",
				(payload: any) => {
					const pos = typeof payload?.position === "number" ? payload.position : (player.getTime?.().current ?? 0);
					const speed = getPlaybackSpeed(payload?.filters ?? player.filter?.active);
					this.scheduler.sync(player, pos, speed);
				},
				{ playerId },
			),
			player.bus.on(
				"player.paused",
				() => {
					this.debug("player.paused: pausing lyrics sync");
					this.scheduler.pause(player);
				},
				{ playerId },
			),
			player.bus.on(
				"player.resumed",
				() => {
					this.debug("player.resumed: resuming lyrics sync");
					this.scheduler.resume(player);
				},
				{ playerId },
			),
			player.bus.on(
				"audio.idle",
				() => {
					this.debug("audio.idle: clearing line schedule");
					this.scheduler.clear(player);
				},
				{ playerId },
			),
			player.bus.on("destroyed", () => this.cleanupPlayer(player), { playerId }),
		);
	}

	detach(playerId: string): void {
		const player = [...this.bindings.keys()].find((candidate) => candidate.playerId === playerId);
		if (player) this.cleanupPlayer(player);
	}

	onDestroy(context?: { player?: Player | null; playerId?: string }): void {
		if (!context?.player && !context?.playerId) {
			for (const player of [...this.bindings.keys()]) this.cleanupPlayer(player);
			return;
		}
		const player = context.player ?? [...this.bindings.keys()].find((candidate) => candidate.playerId === context.playerId);
		if (player) this.cleanupPlayer(player);
	}

	dispose(): void {
		for (const player of [...this.bindings.keys()]) this.cleanupPlayer(player);
	}

	private async handleTrackStart(player: Player, binding: LyricsPlayerBinding, track: Track): Promise<void> {
		const trackKey = getTrackKey(track);
		binding.pendingFetchKey = trackKey;
		this.debug(`trackStart: ${track?.title ?? "<unknown>"} pos=${player.getTime?.().current ?? 0}ms`);
		try {
			const res = await this.fetch(track).catch(() => undefined);
			if (binding.pendingFetchKey === trackKey) binding.pendingFetchKey = undefined;
			if (!res || this.bindings.get(player) !== binding || player.isDestroyed) return;
			const currentTrack = player.queue?.currentTrack;
			if (currentTrack && getTrackKey(currentTrack) !== trackKey) return;

			track.metadata = track.metadata || {};
			(track.metadata as any).lyrics = {
				text: res.text ?? undefined,
				synced: res.synced ?? undefined,
				provider: res.provider,
				url: res.url,
				source: res.source,
			};

			this.debug(`fetched provider=${res.provider} synced=${!!res.synced} textLen=${res.text?.length ?? 0}`);
			if (binding.manager && typeof (binding.manager as any).emit === "function") {
				binding.manager.emit("lyricsCreate", player, track, res);
				binding.manager.emit("lyricsChange", player, track, res);
			} else {
				(player as any)?.emit?.("lyricsCreate", track, res);
				(player as any)?.emit?.("lyricsChange", track, res);
			}

			if (res.synced) {
				const initialPos = Math.max(0, player.getTime?.().current ?? 0);
				const speed = getPlaybackSpeed(player.filter?.active);
				this.scheduler.start(player, track, res, res.synced, initialPos, speed);
			}
		} catch (e: any) {
			if (binding.pendingFetchKey === trackKey) binding.pendingFetchKey = undefined;
			this.debug(`lyrics error: ${e?.message || e}`);
		}
	}

	private cleanupPlayer(player: Player): void {
		const binding = this.bindings.get(player);
		if (binding) {
			for (const unsubscribe of binding.busUnsubscribers.splice(0)) unsubscribe();
			for (const unsubscribe of binding.unsubscribers.splice(0)) unsubscribe();
			this.bindings.delete(player);
		}
		this.scheduler.clear(player);
	}

	async fetch(track?: Track, override?: Partial<LyricsOptions>, player?: Player): Promise<LyricsResult | null> {
		const use: LyricsOptions = { ...this.options, ...(override || {}) } as LyricsOptions;
		if (!track) track = player?.queue.currentTrack ?? (undefined as any);
		if (!track) return null;

		const rawTitle = String(track.title || "");
		const meta = (track.metadata || {}) as Record<string, any>;
		const { title, artist } = resolveTrackQuery(track, rawTitle, meta, !!use.sanitizeTitle);
		const duration = normalizeDuration(track.duration);
		const isrc = extractISRC(track);
		const trackIds = extractTrackIds(track);
		const platformIds = extractPlatformIds(track);
		const includeSynced = !!use.includeSynced;
		const cut = (s?: string | null) => (use.maxLength && s && s.length > use.maxLength ? s.slice(0, use.maxLength) : (s ?? null));

		this.debug(`Fetch Lyrics for: "${title}" artist="${artist}" isrc="${isrc ?? ""}"`);

		const defaultOrder: LyricsProvider[] = ["lastwave", "lrcred", "amll", "lyricsdb", "lrclib", "lyricsovh"];
		const selectedProvider = use.provider;
		const order: LyricsProvider[] =
			selectedProvider === undefined || selectedProvider === "auto" ? defaultOrder
			: typeof selectedProvider === "string" ?
				defaultOrder.includes(selectedProvider) ?
					[selectedProvider]
				:	defaultOrder
			:	[...new Set(selectedProvider.filter((provider) => defaultOrder.includes(provider)))];

		let bestResult: LyricsResult | null = null;
		let bestScore = -1;

		const ctx: LyricsFetchContext = {
			title,
			artist,
			duration,
			isrc,
			trackIds,
			platformIds,
			url: track.url,
			includeSynced,
		};

		for (const provider of order) {
			try {
				const candidate = await fetchFromProvider(provider, ctx, (msg) => this.debug(msg));
				if (!candidate) continue;

				const finalResult: LyricsResult = {
					...candidate,
					text: cut(candidate.text),
					synced: includeSynced ? cut(candidate.synced) : null,
				};
				if (!finalResult.text && !finalResult.synced) continue;

				const score =
					typeof candidate.score === "number" ?
						candidate.score
					:	scoreResult(ctx, {
							title: finalResult.trackName,
							artist: finalResult.artistName,
							isrc: finalResult.isrc,
							syncType: finalResult.syncType ?? (finalResult.synced ? "line" : "plain"),
						});
				finalResult.score = score;

				if (score > bestScore) {
					bestScore = score;
					bestResult = finalResult;
				}

				const syncType = finalResult.syncType ?? (finalResult.synced ? "line" : "plain");
				if (includeSynced && (syncType === "syllable" || syncType === "word") && score >= 65) {
					return bestResult;
				}
				if (!includeSynced && score >= 55) {
					return bestResult;
				}
			} catch (e: any) {
				this.debug(`${provider} fetch failed: ${e?.message || e}`);
			}
		}

		return bestResult;
	}
}

export * from "./types";
