import { BaseExtension, Bus, Player, PlayerManager, Track } from "ziplayer";
import axios from "axios";

/** Supported lyrics providers */
export type LyricsProvider = "lastwave" | "lrcred" | "amll" | "lyricsdb" | "lrclib" | "lyricsovh";

/** Sync granularity of returned lyrics */
export type LyricsSyncType = "syllable" | "word" | "line" | "plain";

/** Word or syllable timing entry */
export interface LyricsWord {
	start: number;
	end: number;
	text: string;
}

/** Structured lyric line entry */
export interface LyricsLineEntry {
	start: number;
	end?: number;
	text: string;
	words?: LyricsWord[];
	isBg?: boolean;
	vocalist?: string;
	translation?: string;
	romanized?: string;
}

const USER_AGENT = "ZiPlayer/1.1.0 (+https://github.com/ZiProject/ZiPlayer; contact: zijipia@gmail.com)";

/**
 * Configuration options for the lyrics extension.
 */
interface LyricsOptions {
	/** Lyrics provider to use (default: "auto") */
	provider?: "auto" | LyricsProvider | readonly LyricsProvider[];
	/** Whether to prefer LRC (synced) lyrics if available (default: true) */
	includeSynced?: boolean;
	/** Whether to automatically fetch lyrics when a track starts (default: true) */
	autoFetchOnTrackStart?: boolean;
	/** Whether to clean noisy suffixes from track titles (default: true) */
	sanitizeTitle?: boolean;
	/** Maximum length for lyrics text (default: 32000) */
	maxLength?: number;
}

/**
 * Result object containing lyrics information and metadata.
 */
export interface LyricsResult {
	/** The provider that supplied the lyrics */
	provider: LyricsProvider;
	/** Sync granularity of the lyrics */
	syncType?: LyricsSyncType;
	/** Human-readable source name */
	source?: string;
	/** Provider credit / homepage URL to link back to wherever lyrics data is shown */
	url?: string;
	/** Plain lyrics text */
	text?: string | null;
	/** LRC (synced) lyrics if available */
	synced?: string | null;
	/** Structured lines with optional word/syllable timings */
	lines?: LyricsLineEntry[];
	/** Current line for per-line updates with synced lyrics */
	current?: string | null;
	/** Previous line for per-line updates */
	previous?: string | null;
	/** Next line for per-line updates */
	next?: string | null;
	/** Current line index for synced lyrics */
	lineIndex?: number;
	/** Current time in milliseconds for synced lyrics */
	timeMs?: number;
	/** Track name as matched by the provider */
	trackName?: string;
	/** Artist name as matched by the provider */
	artistName?: string;
	/** Album name as matched by the provider */
	albumName?: string;
	/** ISRC if available */
	isrc?: string;
	/** Cover artwork URL if available */
	cover?: string;
	/** Accent color if available */
	color?: string;
	/** Match confidence score (0-100) */
	score?: number;
	/** How the match was made (e.g., "exact", "fuzzy") */
	matchedBy?: string;
	/** Language of the lyrics if detected */
	lang?: string | null;
}

type LyricsLine = { timeMs: number; text: string };

interface LyricsSchedule {
	trackKey: string;
	timer: NodeJS.Timeout | null;
	basePositionMs: number;
	basePlayerMs: number;
	anchoredAt: number;
	pausedAt?: number;
	speed: number;
	lines: LyricsLine[];
	nextIndex: number;
	lastEmittedIndex: number;
	result: LyricsResult;
}

interface LyricsPlayerBinding {
	manager?: PlayerManager;
	pendingFetchKey?: string;
	unsubscribers: Array<() => void>;
}

/**
 * Lyrics extension for ZiPlayer that provides automatic lyrics fetching and synchronization.
 *
 * This extension automatically fetches and displays lyrics for playing tracks by:
 * - Fetching lyrics from multiple providers (LRCLIB, Lyrics.ovh)
 * - Supporting both plain text and LRC (synchronized) lyrics
 * - Providing real-time line-by-line updates for synced lyrics
 * - Automatically cleaning and sanitizing track titles for better matching
 * - Emitting events for lyrics creation and updates
 *
 * @example
 * const lyricsExt = new lyricsExt(null, {
 *   provider: "lrclib",
 *   includeSynced: true,
 *   autoFetchOnTrackStart: true
 * });
 *
 * // Add to PlayerManager
 * const manager = new PlayerManager({
 *   extensions: [lyricsExt]
 * });
 *
 * // Listen for lyrics events
 * manager.on("lyricsCreate", (player, track, lyrics) => {
 *   console.log(`Lyrics for ${track.title}: ${lyrics.text}`);
 * });
 *
 * manager.on("lyricsChange", (player, track, lyrics) => {
 *   console.log(`Current line: ${lyrics.current}`);
 * });
 *
 * @since 1.0.0
 */
export class lyricsExt extends BaseExtension {
	name = "lyricsExt";
	version = "1.0.0";
	/** Player given to the constructor (legacy form); attached once on `active()`. Not kept afterwards. */
	private pendingPlayer: Player | null = null;
	private readonly bindings = new Map<Player, LyricsPlayerBinding>();

	private options: LyricsOptions;
	private schedules = new Map<string, LyricsSchedule>();
	private bus: Bus | null = null;
	private manager: PlayerManager | null = null;

	/**
	 * Creates a new lyrics extension instance.
	 *
	 * @param player - The player instance to attach to (optional, can be set later)
	 * @param opts - Configuration options for lyrics fetching
	 * @param opts.provider - Provider to use, an ordered provider list, or "auto" (default: "auto")
	 * @param opts.includeSynced - Whether to prefer LRC lyrics (default: true)
	 * @param opts.autoFetchOnTrackStart - Auto-fetch on track start (default: true)
	 * @param opts.sanitizeTitle - Clean track titles (default: true)
	 * @param opts.maxLength - Maximum lyrics length (default: 32000)
	 *
	 * @example
	 * const lyricsExt = new lyricsExt(null, {
	 *   provider: "lrclib",
	 *   includeSynced: true,
	 *   autoFetchOnTrackStart: true,
	 *   sanitizeTitle: true,
	 *   maxLength: 50000
	 * });
	 */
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
	}

	/**
	 * Activates the lyrics extension with the provided context.
	 *
	 * This method handles the activation process:
	 * - Sets up the player and manager references
	 * - Attaches track start event listeners for automatic lyrics fetching
	 * - Sets up cleanup handlers for track end and player destroy events
	 *
	 * @param alas - Context object containing manager and player references
	 * @returns `true` if activation was successful, `false` otherwise
	 *
	 * @example
	 * const success = lyricsExt.active({
	 *   manager: playerManager,
	 *   player: playerInstance
	 * });
	 */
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
		const binding: LyricsPlayerBinding = { manager: this.manager ?? undefined, unsubscribers: [] };
		this.bindings.set(player, binding);
		binding.unsubscribers.push(
			player.bus.on(
				"track.started",
				(payload: any) => {
					if (!payload?.track) return;
					const key = this.getTrackKey(payload.track);
					const sched = this.schedules.get(player.guildId);
					if (sched && sched.trackKey === key) {
						const pos = Math.max(0, player.getTime?.().current ?? 0);
						const speed = this.getPlaybackSpeed(player.filter?.active);
						this.syncLineSchedule(player, pos, speed);
						return;
					}
					if (binding.pendingFetchKey === key) return;
					void this.handleTrackStart(player, binding, payload.track);
				},
				{ playerId },
			),
			player.bus.on(
				"track.seeked",
				(payload: any) => {
					const pos = typeof payload?.position === "number" ? payload.position : (player.getTime?.().current ?? 0);
					const speed = this.getPlaybackSpeed(player.filter?.active);
					this.syncLineSchedule(player, pos, speed);
				},
				{ playerId },
			),
			player.bus.on(
				"filter.applied",
				(payload: any) => {
					const pos = typeof payload?.position === "number" ? payload.position : (player.getTime?.().current ?? 0);
					const speed = this.getPlaybackSpeed(payload?.filters ?? player.filter?.active);
					this.syncLineSchedule(player, pos, speed);
				},
				{ playerId },
			),
			player.bus.on(
				"player.paused",
				() => {
					this.debug("player.paused: pausing lyrics sync");
					this.pauseLineSchedule(player);
				},
				{ playerId },
			),
			player.bus.on(
				"player.resumed",
				() => {
					this.debug("player.resumed: resuming lyrics sync");
					this.resumeLineSchedule(player);
				},
				{ playerId },
			),
			player.bus.on(
				"audio.idle",
				() => {
					this.debug("audio.idle: clearing line schedule");
					this.clearLineSchedule(player);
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
		const trackKey = this.getTrackKey(track);
		binding.pendingFetchKey = trackKey;
		this.debug(`trackStart: ${track?.title ?? "<unknown>"} pos=${player.getTime?.().current ?? 0}ms`);
		try {
			const res = await this.fetch(track).catch(() => undefined);
			if (binding.pendingFetchKey === trackKey) binding.pendingFetchKey = undefined;
			if (!res || this.bindings.get(player) !== binding || player.isDestroyed) return;
			const currentTrack = player.queue?.currentTrack;
			if (currentTrack && this.getTrackKey(currentTrack) !== trackKey) return;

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
				const speed = this.getPlaybackSpeed(player.filter?.active);
				this.startLineSchedule(player, track, res, res.synced, initialPos, speed);
			}
		} catch (e: any) {
			if (binding.pendingFetchKey === trackKey) binding.pendingFetchKey = undefined;
			this.debug(`lyrics error: ${e?.message || e}`);
		}
	}

	private cleanupPlayer(player: Player): void {
		const binding = this.bindings.get(player);
		if (binding) {
			for (const unsubscribe of binding.unsubscribers.splice(0)) unsubscribe();
			this.bindings.delete(player);
		}
		this.clearLineSchedule(player);
	}

	/**
	 * Fetches lyrics for a given track.
	 *
	 * With `provider: "auto"`, searches providers in priority order:
	 * LastWave -> lrc.red -> AMLL -> LyricsDB -> LRCLIB -> Lyrics.ovh
	 * A provider string queries only that provider; a provider array queries only its listed providers in order.
	 *
	 * Results are scored by:
	 * - ISRC / track ID match (35%)
	 * - Title + artist match (25%)
	 * - Sync quality: syllable > word > line > plain (25%)
	 * - Duration match (15%)
	 *
	 * @param track - The track to fetch lyrics for (uses current track if not provided)
	 * @param override - Options to override for this specific fetch (optional)
	 * @returns Lyrics result object, or null if no lyrics found
	 */
	async fetch(track?: Track, override?: Partial<LyricsOptions>, player?: Player): Promise<LyricsResult | null> {
		const use: LyricsOptions = { ...this.options, ...(override || {}) } as LyricsOptions;
		if (!track) track = player?.queue.currentTrack ?? (undefined as any);
		if (!track) return null;

		const rawTitle = String(track.title || "");
		const meta = (track.metadata || {}) as Record<string, any>;
		const { title, artist } = this.resolveTrackQuery(track, rawTitle, meta, !!use.sanitizeTitle);
		const duration = this.normalizeDuration(track.duration);
		const isrc = this.extractISRC(track);
		const trackIds = this.extractTrackIds(track);
		const platformIds = this.extractPlatformIds(track);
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

		const ctx = {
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
				const candidate = await this.fetchFromProvider(provider, ctx);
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
					:	this.scoreResult(ctx, {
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
				// Return early if we already found a high-confidence word/syllable-sync match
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

	// --- Scheduling per-line updates ---
	private getTrackKey(track: Track): string {
		return track?.id || track?.url || track?.title || "";
	}

	private getPlaybackSpeed(filters?: Array<{ ffmpegFilter?: string }>): number {
		let speed = 1;
		for (const f of filters ?? []) {
			const expr = f?.ffmpegFilter;
			if (!expr) continue;
			for (const m of expr.matchAll(/\batempo\s*=\s*([0-9]+(?:\.[0-9]+)?)/gi)) {
				const v = Number(m[1]);
				if (Number.isFinite(v) && v > 0) speed *= v;
			}
			for (const m of expr.matchAll(/\basetrate\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*\*\s*([0-9]+(?:\.[0-9]+)?)/gi)) {
				const v = Number(m[2]);
				if (Number.isFinite(v) && v > 0) speed *= v;
			}
		}
		return Number.isFinite(speed) && speed > 0 ? speed : 1;
	}

	private getElapsedMs(player: Player, sched: LyricsSchedule): number {
		if (sched.pausedAt !== undefined) return sched.basePositionMs;
		const playerTime = player.getTime?.().current;
		if (typeof playerTime === "number" && Number.isFinite(playerTime)) {
			if (playerTime > sched.basePlayerMs || player.audioPlayer?.state?.status === "playing") {
				return sched.basePositionMs + Math.max(0, playerTime - sched.basePlayerMs) * sched.speed;
			}
		}
		return sched.basePositionMs + (Date.now() - sched.anchoredAt) * sched.speed;
	}

	private startLineSchedule(player: Player, track: Track, result: LyricsResult, lrc: string, initialPosMs: number, speed = 1) {
		if (!lrc) return;
		const guildId = player.guildId;
		this.clearLineSchedule(player);
		const lines = this.parseLRC(lrc);
		if (!lines.length) {
			this.debug("parseLRC: no timed lines");
			return;
		}
		const schedule: LyricsSchedule = {
			trackKey: this.getTrackKey(track),
			timer: null,
			basePositionMs: Math.max(0, initialPosMs),
			basePlayerMs: Math.max(0, player.getTime?.().current ?? initialPosMs),
			anchoredAt: Date.now(),
			speed,
			lines,
			nextIndex: 0,
			lastEmittedIndex: -1,
			result,
		};
		this.schedules.set(guildId, schedule);
		this.debug(`schedule: ${lines.length} lines; pos=${schedule.basePositionMs}ms speed=${speed}`);
		this.syncLineSchedule(player, schedule.basePositionMs, speed);
	}

	private syncLineSchedule(player: Player, positionMs: number, speed = 1): void {
		const sched = this.schedules.get(player.guildId);
		if (!sched) return;
		if (sched.timer) {
			clearTimeout(sched.timer);
			sched.timer = null;
		}
		const clampedPos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0);
		sched.basePositionMs = clampedPos;
		sched.basePlayerMs = Math.max(0, player.getTime?.().current ?? clampedPos);
		sched.anchoredAt = Date.now();
		sched.speed = Number.isFinite(speed) && speed > 0 ? speed : 1;

		let currentIdx = -1;
		for (let i = 0; i < sched.lines.length; i++) {
			if (sched.lines[i].timeMs <= sched.basePositionMs) currentIdx = i;
			else break;
		}
		sched.nextIndex = currentIdx + 1;
		if (currentIdx >= 0 && currentIdx !== sched.lastEmittedIndex) {
			sched.lastEmittedIndex = currentIdx;
			this.debug(`sync emit at idx=${currentIdx} (pos=${sched.basePositionMs}ms, speed=${sched.speed})`);
			this.emitLineAtIndex(player, sched.lines, currentIdx, sched.result);
		}
		this.scheduleNextLine(player, sched);
	}

	private pauseLineSchedule(player: Player) {
		const sched = this.schedules.get(player.guildId);
		if (!sched || sched.pausedAt !== undefined) return;

		if (sched.timer) clearTimeout(sched.timer);
		sched.timer = null;
		sched.basePositionMs = this.getElapsedMs(player, sched);
		sched.pausedAt = Date.now();
		this.debug(`paused lyrics sync at=${sched.pausedAt} pos=${sched.basePositionMs}ms`);
	}

	private resumeLineSchedule(player: Player) {
		const sched = this.schedules.get(player.guildId);
		if (!sched || sched.pausedAt === undefined) return;

		sched.pausedAt = undefined;
		const speed = this.getPlaybackSpeed(player.filter?.active);
		this.syncLineSchedule(player, sched.basePositionMs, speed);
	}

	private scheduleNextLine(player: Player, sched: LyricsSchedule): void {
		if (this.schedules.get(player.guildId) !== sched || player.isDestroyed || sched.pausedAt !== undefined) return;
		const line = sched.lines[sched.nextIndex];
		if (!line) {
			this.schedules.delete(player.guildId);
			return;
		}

		const elapsed = this.getElapsedMs(player, sched);
		const delayMs = Math.max(0, Math.round((line.timeMs - elapsed) / sched.speed));
		sched.timer = setTimeout(() => {
			sched.timer = null;
			if (this.schedules.get(player.guildId) !== sched) return;
			const index = sched.nextIndex++;
			sched.lastEmittedIndex = index;
			this.emitLineAtIndex(player, sched.lines, index, sched.result);
			this.scheduleNextLine(player, sched);
		}, delayMs);
	}

	private emitLineAtIndex(player: Player, lines: LyricsLine[], idx: number, result?: LyricsResult): void {
		const prev = idx > 0 ? lines[idx - 1] : undefined;
		const curr = lines[idx];
		const next = idx + 1 < lines.length ? lines[idx + 1] : undefined;

		// Get current track
		const track = player.queue.currentTrack;
		if (!track) return;

		const payload: LyricsResult = {
			...(result || {
				provider: "lrclib",
				source: "LRCLIB",
				url: "https://lrclib.net/",
			}),
			current: curr?.text ?? null,
			previous: prev?.text ?? null,
			next: next?.text ?? null,
			text: curr?.text ?? null,
			lineIndex: idx,
			timeMs: curr?.timeMs ?? 0,
		};

		this.debug(`emit line idx=${idx} t=${curr?.timeMs} "${this.trunc(curr?.text || "", 80)}"`);
		const manager = this.bindings.get(player)?.manager;
		if (manager && typeof (manager as any).emit === "function") {
			manager.emit("lyricsChange", player, track, payload);
		} else {
			(player as any)?.emit?.("lyricsChange", track, payload);
		}
	}

	private clearLineSchedule(player: Player) {
		const sched = this.schedules.get(player.guildId);
		if (!sched) return;
		if (sched.timer) clearTimeout(sched.timer);
		this.debug(`cleared timer=${sched.timer ? 1 : 0}`);
		this.schedules.delete(player.guildId);
	}

	private parseLRC(input: string): { timeMs: number; text: string }[] {
		const lines = input.split(/\r?\n/);
		const out: { timeMs: number; text: string }[] = [];
		const tag = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
		for (const raw of lines) {
			if (!raw) continue;
			let m: RegExpExecArray | null;
			let lastIndex = 0;
			const times: number[] = [];
			while ((m = tag.exec(raw))) {
				lastIndex = tag.lastIndex;
				const min = parseInt(m[1] || "0", 10);
				const sec = parseInt(m[2] || "0", 10);
				const frac = m[3] ? parseInt(m[3].padEnd(3, "0").slice(0, 3), 10) : 0;
				times.push(min * 60_000 + sec * 1_000 + frac);
			}
			tag.lastIndex = 0;
			const text = raw
				.slice(lastIndex)
				.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
				.replace(/\s{2,}/g, " ")
				.trim();
			if (!times.length || !text) continue;
			for (const t of times) out.push({ timeMs: t, text });
		}
		out.sort((a, b) => a.timeMs - b.timeMs);
		return out;
	}

	private trunc(s: string, n = 60): string {
		if (!s) return "";
		return s.length > n ? s.slice(0, n) + "..." : s;
	}

	// --- Providers ---
	private async httpGet<T = any>(url: string, extraHeaders?: Record<string, string>): Promise<T | null> {
		return axios
			.get<T>(url, {
				timeout: 5_000,
				headers: {
					"User-Agent": USER_AGENT,
					...(extraHeaders || {}),
				},
			})
			.then((r) => r.data)
			.catch(() => null);
	}

	private async fetchFromProvider(
		provider: LyricsProvider,
		ctx: {
			title: string;
			artist: string;
			duration: number | null;
			isrc?: string;
			trackIds: string[];
			platformIds?: {
				spotifyId?: string;
				appleMusicId?: string;
				ncmMusicId?: string;
				qqMusicId?: string;
			};
			url?: string;
			includeSynced: boolean;
		},
	): Promise<LyricsResult | null> {
		switch (provider) {
			case "lastwave":
				return this.queryLastWave(ctx);
			case "lrcred":
				return this.queryLrcRed(ctx);
			case "amll":
				return this.queryAMLL(ctx);
			case "lyricsdb":
				return this.queryLyricsDB(ctx);
			case "lrclib": {
				let lr = await this.queryLRCLIB({
					title: ctx.title,
					artist: ctx.artist,
					duration: ctx.duration,
					includeSynced: ctx.includeSynced,
				});
				if (!lr && ctx.artist) {
					this.debug(`lrclib: retry without artist for title="${ctx.title}"`);
					lr = await this.queryLRCLIB({
						title: ctx.title,
						duration: ctx.duration,
						includeSynced: ctx.includeSynced,
					});
				}
				if (!lr) return null;
				const syncType: LyricsSyncType = lr.syncedLyrics ? "line" : "plain";
				const plainFromSynced = lr.syncedLyrics ? this.stripLRCTags(lr.syncedLyrics) : null;
				return {
					provider: "lrclib",
					syncType,
					source: "LRCLIB",
					url: "https://lrclib.net/",
					text: lr.plainLyrics || plainFromSynced,
					synced: ctx.includeSynced ? lr.syncedLyrics : null,
					trackName: lr.trackName || ctx.title,
					artistName: lr.artistName || ctx.artist,
					albumName: lr.albumName,
					matchedBy: lr.matchedBy,
					lang: lr.language || null,
				};
			}
			case "lyricsovh": {
				this.debug(`lyrics.ovh: query artist="${ctx.artist}" title="${ctx.title}"`);
				const ovh = await this.queryLyricsOVH({
					artist: ctx.artist,
					title: ctx.title,
					duration: ctx.duration,
				});
				if (!ovh) return null;
				if (typeof ovh === "string") {
					return {
						provider: "lyricsovh",
						syncType: "plain",
						source: "Lyrics.ovh",
						url: `https://api.lyrics.ovh/v1/${encodeURIComponent(ctx.artist || "")}/${encodeURIComponent(ctx.title)}`,
						text: ovh,
						synced: null,
						trackName: ctx.title,
						artistName: ctx.artist,
						lang: null,
					};
				}
				return {
					provider: "lyricsovh",
					syncType: "plain",
					source: "Lyrics.ovh",
					url: ovh.url,
					text: ovh.text,
					synced: null,
					trackName: ovh.trackName || ctx.title,
					artistName: ovh.artistName || ctx.artist,
					albumName: ovh.albumName,
					matchedBy: ovh.matchedBy,
					lang: null,
					score: this.scoreResult(ctx, {
						title: ovh.trackName,
						artist: ovh.artistName,
						durationSec: ovh.durationSec,
						syncType: "plain",
					}),
				};
			}
			default:
				return null;
		}
	}

	private async queryLastWave(ctx: {
		title: string;
		artist: string;
		duration: number | null;
		isrc?: string;
		trackIds: string[];
		includeSynced: boolean;
	}): Promise<LyricsResult | null> {
		let data: any = null;
		let matchedBy = "search";

		if (ctx.isrc) {
			data = await this.httpGet<any>(`https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(ctx.isrc)}`);
			if (data?.lines?.length) matchedBy = "isrc";
			else data = null;
		}

		if (!data) {
			const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
			if (!q) return null;
			const search = await this.httpGet<any>(`https://clashgram.org/v1/search?q=${encodeURIComponent(q)}&limit=5`);
			const results: any[] = Array.isArray(search?.results) ? search.results : [];
			if (!results.length) return null;

			const best = this.pickScoredCandidate(results, ctx, (item) => ({
				title: item?.title,
				artist: item?.artist,
				isrc: item?.isrc,
				trackId: item?.id != null ? String(item.id) : undefined,
				durationSec: typeof item?.durationMs === "number" ? item.durationMs / 1000 : undefined,
				syncType: this.normalizeSyncType(item?.syncType),
			}));
			if (!best) return null;

			if (best.isrc) {
				data = await this.httpGet<any>(`https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(best.isrc)}`);
				matchedBy = "isrc";
			} else if (best.title && best.artist) {
				const params = new URLSearchParams({ title: best.title, artist: best.artist });
				data = await this.httpGet<any>(`https://clashgram.org/v1/lyrics?${params}`);
			}
		}

		const rawLines: any[] = Array.isArray(data?.lines) ? data.lines : [];
		if (!rawLines.length) return null;

		const lines: LyricsLineEntry[] = rawLines.map((l) => ({
			start: Number(l.start ?? 0),
			end: typeof l.end === "number" ? l.end : undefined,
			text: String(l.text || "").trim(),
			isBg: typeof l.isBg === "boolean" ? l.isBg : undefined,
			vocalist: typeof l.vocalist === "string" ? l.vocalist : undefined,
			romanized: typeof l.romanized === "string" ? l.romanized : undefined,
			words:
				Array.isArray(l.words) ?
					l.words.map((w: any) => ({
						start: Number(w.start ?? 0),
						end: Number(w.end ?? w.start ?? 0),
						text: String(w.text || ""),
					}))
				:	undefined,
		}));

		const hasWords = lines.some((l) => l.words && l.words.length > 0);
		const syncType: LyricsSyncType =
			data.syncType === "syllable" ? "syllable"
			: data.syncType === "word" || hasWords ? "word"
			: "line";

		const text = lines
			.map((l) => l.text)
			.filter(Boolean)
			.join("\n");
		const synced = ctx.includeSynced ? this.formatLinesToLRC(lines) : null;
		const durationSec = typeof data.durationMs === "number" ? data.durationMs / 1000 : undefined;

		return {
			provider: "lastwave",
			syncType,
			source: "LastWave",
			url: data.isrc ? `https://clashgram.org/v1/lyrics?isrc=${encodeURIComponent(data.isrc)}` : "https://clashgram.org/",
			text,
			synced,
			lines,
			trackName: data.title || ctx.title,
			artistName: data.artist || ctx.artist,
			albumName: data.album,
			isrc: data.isrc,
			matchedBy,
			lang: null,
			score: this.scoreResult(ctx, {
				title: data.title,
				artist: data.artist,
				isrc: data.isrc,
				trackId: data.id != null ? String(data.id) : undefined,
				durationSec,
				syncType,
			}),
		};
	}

	private async queryLrcRed(ctx: {
		title: string;
		artist: string;
		duration: number | null;
		isrc?: string;
		trackIds: string[];
		includeSynced: boolean;
	}): Promise<LyricsResult | null> {
		const headers = {
			"User-Agent": USER_AGENT,
			"X-Client-ID": USER_AGENT,
		};

		let hit: any = ctx.isrc ? { isrc: ctx.isrc, title: ctx.title, artist: ctx.artist } : null;
		let matchedBy = ctx.isrc ? "isrc" : "search";

		if (!hit) {
			const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
			if (!q) return null;
			const search = await this.httpGet<any>(`https://lrc.red/search.json?q=${encodeURIComponent(q)}`, headers);
			const hits: any[] = Array.isArray(search?.hits) ? search.hits : [];
			if (!hits.length) return null;

			hit = this.pickScoredCandidate(hits, ctx, (item) => ({
				title: item?.title,
				artist: item?.artist,
				isrc: item?.isrc,
				durationSec: typeof item?.duration === "number" ? item.duration : undefined,
				syncType: "word",
			}));
			if (!hit?.isrc) return null;
		}

		let rawLrc = await this.httpGet<string>(`https://lrc.red/s/${encodeURIComponent(hit.isrc)}.lrc`, headers);
		let parsed: {
			text: string;
			synced: string | null;
			lines: LyricsLineEntry[];
			syncType: LyricsSyncType;
			lang?: string | null;
		} | null = null;

		if (typeof rawLrc === "string" && rawLrc.trim()) {
			parsed = this.parseEnhancedLRC(rawLrc);
		} else {
			const rawTtml = await this.httpGet<string>(`https://lrc.red/s/${encodeURIComponent(hit.isrc)}.ttml`, headers);
			if (typeof rawTtml === "string" && rawTtml.trim()) {
				parsed = this.parseTTML(rawTtml);
			}
		}

		if (!parsed || (!parsed.text && !parsed.synced)) return null;

		return {
			provider: "lrcred",
			syncType: parsed.syncType,
			source: "lrc.red",
			url: "https://lrc.red/",
			text: parsed.text,
			synced: ctx.includeSynced ? parsed.synced : null,
			lines: parsed.lines,
			trackName: hit.title || ctx.title,
			artistName: hit.artist || ctx.artist,
			albumName: hit.album,
			isrc: hit.isrc,
			cover: typeof hit.cover === "string" ? `${hit.cover}${hit.cover.includes("?") ? "&" : "?"}size=300` : undefined,
			color: hit.color,
			matchedBy,
			lang: parsed.lang ?? null,
			score: this.scoreResult(ctx, {
				title: hit.title,
				artist: hit.artist,
				isrc: hit.isrc,
				durationSec: typeof hit.duration === "number" ? hit.duration : undefined,
				syncType: parsed.syncType,
			}),
		};
	}

	private async queryAMLL(ctx: {
		title: string;
		artist: string;
		duration: number | null;
		isrc?: string;
		trackIds: string[];
		platformIds?: {
			spotifyId?: string;
			appleMusicId?: string;
			ncmMusicId?: string;
			qqMusicId?: string;
		};
		includeSynced: boolean;
	}): Promise<LyricsResult | null> {
		let payload: any = null;
		let matchedBy = "search";

		// 1. Direct lookup via /v1/lyrics/get by ISRC or platform ID when available
		const directParams: Array<[string, string | undefined, string]> = [
			["isrc", ctx.isrc, "isrc"],
			["spotifyId", ctx.platformIds?.spotifyId, "spotifyId"],
			["appleMusicId", ctx.platformIds?.appleMusicId, "appleMusicId"],
			["ncmMusicId", ctx.platformIds?.ncmMusicId, "ncmMusicId"],
			["qqMusicId", ctx.platformIds?.qqMusicId, "qqMusicId"],
		];
		for (const [param, value, sourceTag] of directParams) {
			if (!value) continue;
			const direct = await this.httpGet<any>(`https://api.amll.dev/v1/lyrics/get?${param}=${encodeURIComponent(value)}`);
			if (direct?.status === 200 && typeof direct?.data?.lyrics === "string" && direct.data.lyrics.trim()) {
				payload = direct.data;
				matchedBy = sourceTag;
				break;
			}
		}

		// 2. Fallback to /v1/lyrics/search -> { status: 200, data: { items: SongItem[], pagination } }
		if (!payload) {
			if (!ctx.title) return null;

			const buildUrl = (withArtist: boolean) => {
				const params = new URLSearchParams({ musicName: ctx.title });
				if (withArtist && ctx.artist) params.set("artistName", ctx.artist);
				return `https://api.amll.dev/v1/lyrics/search?${params.toString()}`;
			};

			let search = await this.httpGet<any>(buildUrl(true));
			let items: any[] =
				Array.isArray(search?.data?.items) ? search.data.items
				: Array.isArray(search?.data) ? search.data
				: [];
			if (!items.length && ctx.artist) {
				search = await this.httpGet<any>(buildUrl(false));
				items =
					Array.isArray(search?.data?.items) ? search.data.items
					: Array.isArray(search?.data) ? search.data
					: [];
			}
			if (!items.length) return null;

			const best = this.pickScoredCandidate(items, ctx, (item) => ({
				title: Array.isArray(item?.musicNames) ? item.musicNames[0] : item?.musicName,
				artist: Array.isArray(item?.artistNames) ? item.artistNames.join(", ") : item?.artistName,
				isrc: Array.isArray(item?.isrcs) ? item.isrcs[0] : item?.isrc,
				trackIds: [
					...(Array.isArray(item?.spotifyIds) ? item.spotifyIds : []),
					...(Array.isArray(item?.appleMusicIds) ? item.appleMusicIds : []),
					...(Array.isArray(item?.ncmMusicIds) ? item.ncmMusicIds : []),
					...(Array.isArray(item?.qqMusicIds) ? item.qqMusicIds : []),
				].map(String),
				syncType: "word",
			}));
			if (!best?.id) return null;

			const detail = await this.httpGet<any>(`https://api.amll.dev/v1/lyrics/get?id=${encodeURIComponent(String(best.id))}`);
			payload = detail?.data;
		}

		const ttml = payload?.lyrics;
		if (typeof ttml !== "string" || !ttml.trim()) return null;

		const parsed = this.parseTTML(ttml);
		if (!parsed.text && !parsed.synced) return null;

		const trackName = (Array.isArray(payload.musicNames) ? payload.musicNames[0] : undefined) || ctx.title;
		const artistName = (Array.isArray(payload.artistNames) ? payload.artistNames.join(", ") : undefined) || ctx.artist;
		const albumName = Array.isArray(payload.albumNames) ? payload.albumNames[0] : undefined;
		const isrc = Array.isArray(payload.isrcs) ? payload.isrcs[0] : undefined;
		const candidateIds = [
			...(Array.isArray(payload.spotifyIds) ? payload.spotifyIds : []),
			...(Array.isArray(payload.appleMusicIds) ? payload.appleMusicIds : []),
			...(Array.isArray(payload.ncmMusicIds) ? payload.ncmMusicIds : []),
			...(Array.isArray(payload.qqMusicIds) ? payload.qqMusicIds : []),
		].map(String);

		return {
			provider: "amll",
			syncType: parsed.syncType,
			source: "AMLL",
			url: "https://amll.dev/",
			text: parsed.text,
			synced: ctx.includeSynced ? parsed.synced : null,
			lines: parsed.lines,
			trackName,
			artistName,
			albumName,
			isrc,
			matchedBy: ctx.isrc && isrc === ctx.isrc ? "isrc" : matchedBy,
			lang: parsed.lang ?? null,
			score: this.scoreResult(ctx, {
				title: trackName,
				artist: artistName,
				isrc,
				trackIds: candidateIds,
				syncType: parsed.syncType,
			}),
		};
	}

	private async queryLyricsDB(ctx: {
		title: string;
		artist: string;
		duration: number | null;
		isrc?: string;
		trackIds: string[];
		url?: string;
		includeSynced: boolean;
	}): Promise<LyricsResult | null> {
		const urls: Array<{ reqUrl: string; matchedBy: string }> = [];

		if (ctx.url && this.isSupportedLyricsDBUrl(ctx.url)) {
			urls.push({
				reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?url=${encodeURIComponent(ctx.url)}&format=ttml&translation=none&pronunciation=none`,
				matchedBy: "url",
			});
		}
		if (ctx.isrc) {
			urls.push({
				reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?platform=isrc&id=${encodeURIComponent(ctx.isrc)}&format=ttml&translation=none&pronunciation=none`,
				matchedBy: "isrc",
			});
		}
		const q = [ctx.title, ctx.artist].filter(Boolean).join(" ").trim();
		if (q) {
			urls.push({
				reqUrl: `https://lyricsdb.kollod.dev/api/lyrics?q=${encodeURIComponent(q)}&format=ttml&translation=none&pronunciation=none`,
				matchedBy: "search",
			});
		}

		for (const attempt of urls) {
			const raw = await this.httpGet<string>(attempt.reqUrl);
			if (typeof raw !== "string" || !raw.includes("<tt")) continue;
			const parsed = this.parseTTML(raw);
			if (!parsed.text && !parsed.synced) continue;

			return {
				provider: "lyricsdb",
				syncType: parsed.syncType,
				source: "LyricsDB",
				url: "https://lyricsdb.kollod.dev/",
				text: parsed.text,
				synced: ctx.includeSynced ? parsed.synced : null,
				lines: parsed.lines,
				trackName: ctx.title,
				artistName: ctx.artist,
				isrc: ctx.isrc,
				matchedBy: attempt.matchedBy,
				lang: parsed.lang ?? null,
				score: this.scoreResult(ctx, {
					title: ctx.title,
					artist: ctx.artist,
					isrc: ctx.isrc,
					trackIdMatched: attempt.matchedBy === "url" || attempt.matchedBy === "isrc",
					syncType: parsed.syncType,
				}),
			};
		}

		return null;
	}

	private async queryLRCLIB(input: {
		title: string;
		artist?: string;
		duration?: number | null; // seconds
		includeSynced: boolean;
	}): Promise<null | {
		trackName?: string;
		artistName?: string;
		albumName?: string;
		language?: string | null;
		matchedBy?: string;
		plainLyrics?: string | null;
		syncedLyrics?: string | null;
	}> {
		const params: Record<string, string> = {};
		if (input.title) params["track_name"] = input.title;
		if (input.artist) params["artist_name"] = input.artist;
		if (typeof input.duration === "number" && Number.isFinite(input.duration)) {
			params["duration"] = String(Math.round(input.duration));
		}

		const qs = new URLSearchParams(params).toString();
		const url = `https://lrclib.net/api/search?${qs}`;
		const res = (await this.httpGet<any[]>(url)) ?? [];

		const items: any[] = Array.isArray(res) ? res : [];
		if (!items.length) {
			const q = [input.artist, input.title].filter(Boolean).join(" ");
			if (!q) return null;
			const fuzzy = (await this.httpGet<any[]>(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`)) ?? [];
			if (!fuzzy?.length) return null;
			return this.pickBest(fuzzy, !!input.includeSynced);
		}

		return this.pickBest(items, !!input.includeSynced);
	}

	private pickBest(items: any[], preferSynced: boolean) {
		if (!items?.length) return null;
		let best = items[0];
		if (preferSynced) {
			const withSynced = items.find((i) => !!i?.syncedLyrics);
			if (withSynced) best = withSynced;
		}
		return {
			trackName: best?.trackName ?? best?.track_name,
			artistName: best?.artistName ?? best?.artist_name,
			albumName: best?.albumName ?? best?.album_name,
			language: best?.language ?? best?.lang ?? null,
			matchedBy: best?.matchedBy ?? best?.matched_by,
			plainLyrics: best?.plainLyrics ?? best?.plain_lyrics ?? null,
			syncedLyrics: best?.syncedLyrics ?? best?.synced_lyrics ?? null,
		} as any;
	}

	private async queryLyricsOVH(input: { artist?: string; title: string; duration?: number | null }): Promise<
		| string
		| {
				text: string;
				trackName?: string;
				artistName?: string;
				albumName?: string;
				durationSec?: number;
				url: string;
				matchedBy: string;
		  }
		| null
	> {
		const rawArtist = (input.artist || "").trim();
		const rawTitle = (input.title || "").trim();
		if (!rawTitle) return null;

		const searchTerms = [[rawTitle, rawArtist].filter(Boolean).join(" "), rawTitle].filter(
			(v, i, arr) => Boolean(v) && arr.indexOf(v) === i,
		);

		let matchedArtist = "";
		let matchedTitle = "";
		let matchedAlbum: string | undefined;
		let matchedDuration: number | undefined;
		let matchedBy = "direct";

		for (const term of searchTerms) {
			const suggest = await this.httpGet<any>(`https://api.lyrics.ovh/suggest/${encodeURIComponent(term)}`);
			const items: any[] = Array.isArray(suggest?.data) ? suggest.data : [];
			if (!items.length) continue;

			const best = this.pickScoredCandidate(
				items,
				{
					title: rawTitle,
					artist: rawArtist,
					duration: input.duration ?? null,
					trackIds: [],
				},
				(item) => ({
					title: item?.title,
					artist: item?.artist?.name,
					durationSec: typeof item?.duration === "number" ? item.duration : undefined,
					syncType: "plain",
				}),
			);

			if (best?.artist?.name && best?.title) {
				matchedArtist = String(best.artist.name).trim();
				matchedTitle = String(best.title).trim();
				matchedAlbum = best?.album?.title;
				matchedDuration = typeof best?.duration === "number" ? best.duration : undefined;
				matchedBy = "suggest";
				break;
			}
		}

		if (!matchedArtist || !matchedTitle) {
			if (!rawArtist) return null;
			matchedArtist = rawArtist;
			matchedTitle = rawTitle;
		}

		const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(matchedArtist)}/${encodeURIComponent(matchedTitle)}`;
		const data = await this.httpGet<any>(url);
		const raw = data?.lyrics as string | undefined;
		if (!raw || typeof raw !== "string") return null;

		return {
			text: raw.replace(/\r\n/g, "\n").trim(),
			trackName: matchedTitle,
			artistName: matchedArtist,
			albumName: matchedAlbum,
			durationSec: matchedDuration,
			url: "https://lyrics.ovh/",
			matchedBy,
		};
	}

	// --- Parsers (TTML & Enhanced LRC) ---
	private parseTTML(ttml: string): {
		text: string;
		synced: string | null;
		lines: LyricsLineEntry[];
		syncType: LyricsSyncType;
		lang?: string | null;
	} {
		const langMatch = ttml.match(/<tt\b[^>]*\bxml:lang=["']([^"']+)["']/i);
		const timingMatch = ttml.match(/<tt\b[^>]*\bitunes:timing=["']([^"']+)["']/i);
		const declaredTiming = timingMatch?.[1]?.toLowerCase();

		const lines: LyricsLineEntry[] = [];
		const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
		let pMatch: RegExpExecArray | null;
		let hasWordTiming = false;
		let hasSyllableHint = declaredTiming === "syllable";

		while ((pMatch = pRegex.exec(ttml))) {
			const attrs = pMatch[1] || "";
			const inner = pMatch[2] || "";

			const begin = this.parseTTMLTime(this.getXmlAttr(attrs, "begin"));
			const end = this.parseTTMLTime(this.getXmlAttr(attrs, "end"));
			const agent = this.getXmlAttr(attrs, "ttm:agent");
			const role = this.getXmlAttr(attrs, "ttm:role");
			const isBg = role === "x-bg" || undefined;

			let translation: string | undefined;
			let romanized: string | undefined;
			const words: LyricsWord[] = [];

			// Extract and strip translation / pronunciation spans first so they never leak into line text or words
			const cleanedInner = inner.replace(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi, (full, sAttrs, sBody) => {
				const sRole = this.getXmlAttr(sAttrs || "", "ttm:role");
				if (sRole === "x-translation") {
					const txt = this.decodeXmlEntities(String(sBody).replace(/<[^>]+>/g, "")).trim();
					if (txt) translation = translation ? `${translation} ${txt}` : txt;
					return "";
				}
				if (sRole === "x-roman" || sRole === "x-pronunciation") {
					const txt = this.decodeXmlEntities(String(sBody).replace(/<[^>]+>/g, "")).trim();
					if (txt) romanized = romanized ? `${romanized} ${txt}` : txt;
					return "";
				}
				return full;
			});

			const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
			let sMatch: RegExpExecArray | null;
			let lineParts: string[] = [];
			let lastSpanEnd = 0;

			while ((sMatch = spanRegex.exec(cleanedInner))) {
				const sAttrs = sMatch[1] || "";
				const sTextRaw = this.decodeXmlEntities(sMatch[2].replace(/<[^>]+>/g, ""));

				const between = this.decodeXmlEntities(cleanedInner.slice(lastSpanEnd, sMatch.index).replace(/<[^>]+>/g, ""));
				if (between && !/^\s+$/.test(between)) {
					lineParts.push(between);
				} else if (between && lineParts.length > 0 && !/\s$/.test(lineParts[lineParts.length - 1])) {
					lineParts.push(" ");
				}
				lastSpanEnd = spanRegex.lastIndex;

				const wBegin = this.parseTTMLTime(this.getXmlAttr(sAttrs, "begin"));
				const wEnd = this.parseTTMLTime(this.getXmlAttr(sAttrs, "end"));

				if (wBegin !== null) {
					hasWordTiming = true;
					// If a timed span has no trailing/leading whitespace and follows another timed span without space, it may be syllable-timed
					if (words.length > 0 && !/\s$/.test(words[words.length - 1].text) && !/^\s/.test(sTextRaw) && !between) {
						hasSyllableHint = true;
					}
					words.push({
						start: wBegin,
						end: wEnd ?? wBegin,
						text: sTextRaw,
					});
				}
				if (sTextRaw) lineParts.push(sTextRaw);
			}

			let lineText = "";
			if (lineParts.length > 0) {
				lineText = lineParts.join("").replace(/\s+/g, " ").trim();
			} else {
				const stripped = cleanedInner.replace(/<[^>]+>/g, "");
				lineText = this.decodeXmlEntities(stripped).replace(/\s+/g, " ").trim();
			}

			if (!lineText) continue;

			const startMs = begin ?? words[0]?.start ?? 0;
			const endMs = end ?? words[words.length - 1]?.end;

			lines.push({
				start: startMs,
				...(typeof endMs === "number" ? { end: endMs } : {}),
				text: lineText,
				...(words.length ? { words } : {}),
				...(isBg ? { isBg } : {}),
				...(agent ? { vocalist: agent } : {}),
				...(translation ? { translation } : {}),
				...(romanized ? { romanized } : {}),
			});
		}

		lines.sort((a, b) => a.start - b.start);
		const syncType: LyricsSyncType =
			hasSyllableHint && hasWordTiming ? "syllable"
			: hasWordTiming || declaredTiming === "word" ? "word"
			: lines.length > 0 ? "line"
			: "plain";

		const text = lines
			.map((l) => l.text)
			.filter(Boolean)
			.join("\n");
		const synced = lines.length ? this.formatLinesToLRC(lines) : null;

		return {
			text,
			synced,
			lines,
			syncType,
			lang: langMatch?.[1] ?? null,
		};
	}

	private parseEnhancedLRC(input: string): {
		text: string;
		synced: string | null;
		lines: LyricsLineEntry[];
		syncType: LyricsSyncType;
	} {
		const rawLines = input.split(/\r?\n/);
		const lines: LyricsLineEntry[] = [];
		const lineTag = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
		const wordTag = /<(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?>/g;
		let hasWordTiming = false;

		for (const raw of rawLines) {
			if (!raw.trim()) continue;
			let m: RegExpExecArray | null;
			let lastIndex = 0;
			const times: number[] = [];

			while ((m = lineTag.exec(raw))) {
				lastIndex = lineTag.lastIndex;
				times.push(this.parseClockParts(m[1], m[2], m[3]));
			}
			lineTag.lastIndex = 0;
			if (!times.length) continue;

			const body = raw.slice(lastIndex);
			const words: LyricsWord[] = [];
			const wordMatches: Array<{ time: number; index: number; endIndex: number }> = [];
			let wm: RegExpExecArray | null;
			while ((wm = wordTag.exec(body))) {
				wordMatches.push({
					time: this.parseClockParts(wm[1], wm[2], wm[3]),
					index: wm.index,
					endIndex: wordTag.lastIndex,
				});
			}
			wordTag.lastIndex = 0;

			if (wordMatches.length > 0) {
				hasWordTiming = true;
				for (let i = 0; i < wordMatches.length; i++) {
					const curr = wordMatches[i];
					const next = wordMatches[i + 1];
					const wordText = body.slice(curr.endIndex, next ? next.index : body.length);
					if (!wordText) continue;
					words.push({
						start: curr.time,
						end: next ? next.time : curr.time,
						text: wordText,
					});
				}
			}

			const cleanText = body
				.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
				.replace(/\s{2,}/g, " ")
				.trim();
			if (!cleanText) continue;

			for (const t of times) {
				lines.push({
					start: t,
					text: cleanText,
					...(words.length ? { words } : {}),
				});
			}
		}

		lines.sort((a, b) => a.start - b.start);
		const syncType: LyricsSyncType =
			hasWordTiming ? "word"
			: lines.length > 0 ? "line"
			: "plain";
		const text = lines.length ? lines.map((l) => l.text).join("\n") : this.stripLRCTags(input);
		const synced = lines.length ? input.trim() : null;

		return { text, synced, lines, syncType };
	}

	private formatLinesToLRC(lines: LyricsLineEntry[]): string {
		return lines
			.map((l) => {
				const lineStamp = `[${this.formatLRCTime(l.start)}]`;
				if (l.words && l.words.length > 0) {
					const wordBody = l.words
						.map((w) => `<${this.formatLRCTime(w.start)}>${w.text}`)
						.join("")
						.trim();
					return `${lineStamp}${wordBody}`;
				}
				return `${lineStamp}${l.text}`;
			})
			.join("\n");
	}

	private formatLRCTime(ms: number): string {
		const clamped = Math.max(0, Math.round(ms));
		const min = Math.floor(clamped / 60_000);
		const sec = Math.floor((clamped % 60_000) / 1000);
		const cs = Math.floor((clamped % 1000) / 10);
		return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
	}

	private parseClockParts(minStr?: string, secStr?: string, fracStr?: string): number {
		const min = parseInt(minStr || "0", 10);
		const sec = parseInt(secStr || "0", 10);
		const frac = fracStr ? parseInt(fracStr.padEnd(3, "0").slice(0, 3), 10) : 0;
		return min * 60_000 + sec * 1_000 + frac;
	}

	private parseTTMLTime(val?: string | null): number | null {
		if (!val) return null;
		const s = val.trim();
		if (/^\d+(?:\.\d+)?ms$/i.test(s)) {
			return Math.round(parseFloat(s));
		}
		if (/^\d+(?:\.\d+)?s?$/i.test(s)) {
			return Math.round(parseFloat(s) * 1000);
		}
		const parts = s.split(":");
		if (parts.length === 2) {
			const min = parseFloat(parts[0]);
			const sec = parseFloat(parts[1]);
			if (Number.isFinite(min) && Number.isFinite(sec)) return Math.round((min * 60 + sec) * 1000);
		}
		if (parts.length === 3) {
			const hr = parseFloat(parts[0]);
			const min = parseFloat(parts[1]);
			const sec = parseFloat(parts[2]);
			if (Number.isFinite(hr) && Number.isFinite(min) && Number.isFinite(sec)) {
				return Math.round((hr * 3600 + min * 60 + sec) * 1000);
			}
		}
		return null;
	}

	private getXmlAttr(attrs: string, name: string): string | null {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const m = attrs.match(new RegExp(`(?:^|\\s)${escaped}=["']([^"']*)["']`, "i"));
		return m ? this.decodeXmlEntities(m[1]) : null;
	}

	private decodeXmlEntities(s: string): string {
		return s
			.replace(/&amp;/g, "&")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&apos;/g, "'")
			.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
			.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
	}

	private stripLRCTags(input: string): string {
		return input
			.replace(/\[(?:ti|ar|al|au|length|by|offset|re|ve):[^\]]*\]/gi, "")
			.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, "")
			.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, "")
			.replace(/\r\n/g, "\n")
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean)
			.join("\n");
	}

	// --- Scoring & Matching ---
	private pickScoredCandidate<T>(
		items: T[],
		ctx: { title: string; artist: string; duration: number | null; isrc?: string; trackIds: string[] },
		extract: (item: T) => {
			title?: string;
			artist?: string;
			isrc?: string;
			trackId?: string;
			trackIds?: string[];
			durationSec?: number;
			syncType?: LyricsSyncType;
		},
	): T | null {
		if (!items.length) return null;
		let best = items[0];
		let bestScore = -1;
		for (const item of items) {
			const score = this.scoreResult(ctx, extract(item));
			if (score > bestScore) {
				bestScore = score;
				best = item;
			}
		}
		return best;
	}

	private scoreResult(
		ctx: { title: string; artist: string; duration: number | null; isrc?: string; trackIds: string[] },
		candidate: {
			title?: string;
			artist?: string;
			isrc?: string;
			trackId?: string;
			trackIds?: string[];
			trackIdMatched?: boolean;
			durationSec?: number;
			syncType?: LyricsSyncType;
		},
	): number {
		// 1. ISRC / track ID match (35%)
		let idScore = 0;
		const normCtxIsrc = ctx.isrc?.trim().toUpperCase();
		const normCandIsrc = candidate.isrc?.trim().toUpperCase();
		const candIds = new Set<string>([candidate.trackId, ...(candidate.trackIds || [])].filter((v): v is string => Boolean(v)));
		if (
			candidate.trackIdMatched ||
			(normCtxIsrc && normCandIsrc && normCtxIsrc === normCandIsrc) ||
			ctx.trackIds.some((id) => candIds.has(id))
		) {
			idScore = 35;
		}

		// 2. Title + Artist match (25%)
		const titleSim = this.textSimilarity(ctx.title, candidate.title || "");
		const artistSim =
			ctx.artist ? this.textSimilarity(ctx.artist, candidate.artist || "")
			: candidate.artist ? 0.5
			: 0.5;
		const metaScore = (titleSim * 0.6 + artistSim * 0.4) * 25;

		// 3. Sync quality (25%): syllable > word > line > plain
		const syncWeights: Record<LyricsSyncType, number> = {
			syllable: 25,
			word: 20,
			line: 12.5,
			plain: 5,
		};
		const syncScore = syncWeights[candidate.syncType || "plain"] ?? 5;

		// 4. Duration match (15%)
		let durationScore = 7.5;
		if (typeof ctx.duration === "number" && typeof candidate.durationSec === "number" && candidate.durationSec > 0) {
			const diff = Math.abs(ctx.duration - candidate.durationSec);
			if (diff <= 2) durationScore = 15;
			else if (diff <= 5) durationScore = 12;
			else if (diff <= 10) durationScore = 8;
			else if (diff <= 20) durationScore = 4;
			else durationScore = 0;
		}

		return Math.round((idScore + metaScore + syncScore + durationScore) * 100) / 100;
	}

	private textSimilarity(a: string, b: string): number {
		const na = this.normalizeMatchText(a);
		const nb = this.normalizeMatchText(b);
		if (!na || !nb) return 0;
		if (na === nb) return 1;
		if (na.includes(nb) || nb.includes(na)) return 0.85;

		const ta = new Set(na.split(" ").filter(Boolean));
		const tb = new Set(nb.split(" ").filter(Boolean));
		if (!ta.size || !tb.size) return 0;
		let overlap = 0;
		for (const token of ta) {
			if (tb.has(token)) overlap++;
		}
		return (2 * overlap) / (ta.size + tb.size);
	}

	private normalizeMatchText(s: string): string {
		return s
			.toLowerCase()
			.normalize("NFKC")
			.replace(/[^\p{L}\p{N}\s]+/gu, " ")
			.replace(/\s+/g, " ")
			.trim();
	}

	private normalizeSyncType(raw?: string): LyricsSyncType {
		const s = String(raw || "").toLowerCase();
		if (s === "syllable") return "syllable";
		if (s === "word") return "word";
		if (s === "line") return "line";
		return "plain";
	}

	private extractISRC(track: Track): string | undefined {
		const meta = (track.metadata || {}) as Record<string, any>;
		const raw = meta.isrc || (track as any).isrc || meta.externalIds?.isrc;
		return typeof raw === "string" && raw.trim() ? raw.trim().toUpperCase() : undefined;
	}

	private extractPlatformIds(track: Track): {
		spotifyId?: string;
		appleMusicId?: string;
		ncmMusicId?: string;
		qqMusicId?: string;
	} {
		const meta = (track.metadata || {}) as Record<string, any>;
		const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
		const spotifyFromUrl = track.url?.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/)?.[1];
		return {
			spotifyId: str(meta.spotifyId) || spotifyFromUrl,
			appleMusicId: str(meta.appleMusicId),
			ncmMusicId: str(meta.ncmMusicId),
			qqMusicId: str(meta.qqMusicId),
		};
	}

	private extractTrackIds(track: Track): string[] {
		const meta = (track.metadata || {}) as Record<string, any>;
		const ids = new Set<string>();
		for (const val of [track.id, meta.spotifyId, meta.appleMusicId, meta.ncmMusicId, meta.qqMusicId, meta.youtubeId]) {
			if (typeof val === "string" && val.trim()) ids.add(val.trim());
		}
		if (track.url) {
			const yt = track.url.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
			if (yt?.[1]) ids.add(yt[1]);
			const sp = track.url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
			if (sp?.[1]) ids.add(sp[1]);
		}
		return [...ids];
	}

	private isSupportedLyricsDBUrl(url: string): boolean {
		return /(?:youtube\.com|youtu\.be|open\.spotify\.com|music\.apple\.com|deezer\.com|music\.163\.com|y\.qq\.com)/i.test(url);
	}

	// --- Helpers ---
	private resolveTrackQuery(
		track: Track,
		rawTitle: string,
		meta: Record<string, any>,
		sanitizeTitle: boolean,
	): { artist: string; title: string } {
		const music = meta.music && typeof meta.music === "object" ? (meta.music as Record<string, any>) : undefined;
		const metaArtists =
			Array.isArray(meta.artists) ?
				meta.artists
					.map((a: any) => (typeof a === "string" ? a.trim() : a?.name?.trim()))
					.filter(Boolean)
					.join(", ")
			:	undefined;

		if (music) {
			const musicArtists =
				Array.isArray(music.artists) ?
					music.artists
						.map((a: any) => (typeof a === "string" ? a.trim() : a?.name?.trim()))
						.filter(Boolean)
						.join(", ")
				:	undefined;
			const musicArtist = (typeof music.artist === "string" && music.artist.trim()) || musicArtists || "";
			const musicTitle =
				(typeof music.cleanTitle === "string" && music.cleanTitle.trim()) ||
				(typeof music.title === "string" && music.title.trim()) ||
				"";

			if (music.source === "youtube_music" && musicTitle) {
				const finalTitle = sanitizeTitle ? this.cleanTitle(musicTitle) || musicTitle : musicTitle;
				const finalArtist = musicArtist.replace(/\s*-\s*Topic$/i, "").trim();
				return { title: finalTitle, artist: finalArtist };
			}

			if (musicTitle) {
				const fallbackAuthor =
					musicArtist ||
					metaArtists ||
					(typeof meta.author === "string" && meta.author !== music.channel ? meta.author : undefined);
				return this.deriveArtistAndTitle(musicTitle, fallbackAuthor, sanitizeTitle);
			}
		}

		const fallbackAuthor = metaArtists || (meta.author as string | undefined) || (track.author as string | undefined);
		return this.deriveArtistAndTitle(rawTitle, fallbackAuthor, sanitizeTitle);
	}

	private isNoiseSegment(segment: string): boolean {
		const s = segment.trim();
		if (!s) return true;
		return /^(?:album\b|track\s*(?:no\.?|#)?\s*\d+|disc\s*\d+|cd\s*\d+|ep\b|ost\b|official\s+(?:music\s+)?(?:video|audio)|lyric(?:s)?\s+video|mv\b|full\b|hd\b|4k\b|(?:type\s+)?beat\b|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)\b|instrumental\b|karaoke\b|off\s*vocal\b|no\s*vocal\b|backing\s*track\b|playback\b|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay|hot|mới|phim)\b|bxh\b|top\s+\d+\b|tuyển\s+tập\b|liên\s+khúc\b|nonstop\b|vinahouse\b|triệu\s+view\b|vietsub\b|tone\s+(?:nam|nữ)\b|sped\s*up\b|speed\s*up\b|slowed\b|nightcore\b)/i.test(
			s,
		);
	}

	private segmentMatchesArtist(segment: string, artist: string): boolean {
		const normSeg = this.normalizeMatchText(segment);
		const normArt = this.normalizeMatchText(artist);
		if (!normSeg || !normArt) return false;
		return normSeg === normArt || normSeg.includes(normArt) || normArt.includes(normSeg);
	}

	private deriveArtistAndTitle(rawTitle: string, metadataAuthor?: string, sanitizeTitle = Boolean(this.options.sanitizeTitle)) {
		let artist = (metadataAuthor || "").trim();
		let title = String(rawTitle || "").trim();

		// Clean common channel suffixes
		if (artist.endsWith(" - Topic")) artist = artist.replace(/\s*-\s*Topic$/i, "");

		if (sanitizeTitle && title.includes("|")) {
			const segments = title
				.split(/\s*\|\s*/)
				.map((seg) => this.cleanTitle(seg))
				.filter((seg) => seg && !this.isNoiseSegment(seg));

			if (segments.length >= 2) {
				if (artist) {
					const nonArtist = segments.filter((seg) => !this.segmentMatchesArtist(seg, artist));
					if (nonArtist.length > 0) {
						title = nonArtist[0];
					} else {
						title = segments[0];
					}
				} else {
					artist = segments[0];
					title = segments[1];
				}
				return { artist: artist.trim(), title: title.trim() };
			}
			if (segments.length === 1) {
				title = segments[0];
			}
		}

		if (sanitizeTitle) {
			title = this.cleanTitle(title);
		}

		// If author missing, try split pattern "Artist - Title"
		if (!artist && /\s-\s/.test(rawTitle)) {
			const [maybeArtist, maybeTitle] = rawTitle.split(/\s-\s/, 2);
			if (maybeArtist && maybeTitle) {
				artist = maybeArtist.trim();
				title = sanitizeTitle ? this.cleanTitle(maybeTitle) : maybeTitle.trim();
			}
		}

		// Final pass trims
		artist = artist.trim();
		title = title.trim();
		return { artist, title };
	}

	private cleanTitle(t: string): string {
		let s = t.normalize("NFKC").replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ");
		// Strip parenthetical/bracketed tags
		s = s.replace(/\s*(?:\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\})\s*/g, " ");
		// Strip trailing "- Track No.4", "- Remaster...", "- Official Video", "- Beat...", "- BXH / Top..." suffixes
		s = s.replace(
			/\s+-\s+(?:track\s*(?:no\.?|#)?\s*\d+|(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?|official\s+(?:music\s+)?(?:video|audio)|lyric(?:s)?\s+video|mv|visualizer|(?:type\s+)?beat(?:\s+.*)?|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)(?:\s+.*)?|instrumental|karaoke|off\s*vocal|no\s*vocal|backing\s*track|playback|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay|hot|mới|phim)(?:\s+.*)?|bxh(?:\s+.*)?|top\s+\d+(?:\s+.*)?|tuyển\s+tập(?:\s+.*)?|liên\s+khúc(?:\s+.*)?|nonstop(?:\s+.*)?|vinahouse(?:\s+.*)?|tone\s+(?:nam|nữ)|sped\s*up|speed\s*up|slowed(?:\s*(?:\+|&)?\s*reverb)?|nightcore)\s*$/i,
			"",
		);
		// Strip standalone media, quality, beat/karaoke, and Vietnamese compilation/remix labels
		s = s.replace(
			/\b(?:official\s+(?:music\s+)?video|official\s+audio|lyric(?:s)?\s+video|music\s+video|lyrics?|visualizer|audio\s+only|full\s+(?:album|mv|audio|video|beat|hd)|mv|hd|4k|vietsub|type\s+beat|bản\s+(?:beat|full|đầy\s+đủ|gốc|remix|cover|live|acoustic|lofi)|beat\s+(?:chuẩn|gốc|karaoke|remix|acoustic|tone\s+(?:nam|nữ))|instrumental|karaoke|off\s*vocal|no\s*vocal|backing\s*track|playback|nhạc\s+(?:nền|không\s+lời|trẻ|remix|tiktok|tik\s*tok|sàn|bay|chill|lofi|buồn|tâm\s+trạng|hay(?:\s+nhất)?|hot|mới(?:\s+nhất)?|phim)|bxh|top\s+\d+|tuyển\s+tập|liên\s+khúc|nonstop|vinahouse|tik\s*tok|triệu\s+view|hay\s+nhất(?:\s+hiện\s+nay)?|mới\s+nhất(?:\s+hiện\s+nay)?|tone\s+(?:nam|nữ)|sped\s*up|speed\s*up|slowed(?:\s*(?:\+|&)?\s*reverb)?|nightcore)\b/gi,
			"",
		);
		// Strip trailing "beat" or standalone "remix" / year suffix left at the end
		s = s.replace(/\s+\b(?:beat|remix)\b(?:\s+\d{4})?\s*$/i, "");
		// Strip trailing featuring clauses
		s = s.replace(/\b(?:ft\.?|feat\.?|featuring)\s+[^|\-–]+/gi, "");
		// Normalize separators and trim edges
		s = s
			.replace(/[|•·~]+/g, " ")
			.replace(/\s{2,}/g, " ")
			.replace(/^[\s\-]+|[\s\-]+$/g, "")
			.trim();
		return s;
	}

	private normalizeDuration(d: number | undefined): number | null {
		if (typeof d === "number") {
			// Most tracks store seconds; some may store ms if extremely large
			if (d > 0 && d < 1000 * 60 * 60) return Math.round(d);
			if (d > 1000) return Math.round(d / 1000);
		}
		return null;
	}
}
