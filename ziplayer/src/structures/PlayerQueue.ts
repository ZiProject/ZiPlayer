import type { Bus } from "../bus";
import type { LoopMode, LoopModeInput, PlayerSession, Track } from "../types";

export const MAX_HISTORY_SIZE = 200;
export const MAX_QUEUE_SIZE = 1000;
const MAX_RELATED_SIZE = 50;

const LOOP_MODES = ["off", "track", "queue", "autoplay"] as const;

/** `0 | 1 | 2 | 3` or the mode name. Returns `undefined` for anything else. */
export function parseLoopMode(mode: unknown): LoopMode | undefined {
	if (typeof mode === "number") return LOOP_MODES[mode];
	return LOOP_MODES.find((name) => name === mode);
}

/**
 * Queue of one player: state plus every rule that changes it.
 *
 * `add` / `insert` / `remove` / `clear` / `shuffle` go through the bus, so user hooks still see them.
 * The `*Now` methods mutate directly and are what `QueueController` runs for those bus calls.
 */
export class PlayerQueue {
	public tracks: Track[] = [];
	public currentTrack: Track | null = null;
	public willNext: Track | null = null;
	public loopMode: LoopMode = "off";
	public version = 0;
	public restoredPosition?: number;

	protected past: Track[] = [];
	protected suggestions: Track[] = [];
	protected autoPlayOn = false;

	public constructor(
		protected readonly bus: Bus,
		/** Updated by `QueueController.rekey()`. */
		public playerId: string,
	) {}

	public get current(): Track | null {
		return this.currentTrack;
	}
	public get previousTracks(): Track[] {
		return this.past.slice();
	}
	public get relatedTracks(): Track[] {
		return this.suggestions.slice();
	}
	public get size(): number {
		return this.tracks.length;
	}
	public get isEmpty(): boolean {
		return this.tracks.length === 0;
	}
	public get autoPlay(): boolean {
		return this.autoPlayOn;
	}
	public set autoPlay(enabled: boolean) {
		this.setAutoPlayNow(enabled);
	}
	public autoPlayEnabled = (): boolean => this.autoPlayOn;

	public add = (input: Track | Track[]) =>
		this.bus.exec("queue.add", {
			playerId: this.playerId,
			...(Array.isArray(input) ? { tracks: input } : { track: input }),
			alreadyPlaying: true,
		});
	public insert = (track: Track, index?: number) => this.bus.exec("queue.insert", { playerId: this.playerId, track, index });
	public remove = (index: number) => this.bus.value<Track | null>("queue.remove", { playerId: this.playerId, index });
	public clear = () => this.bus.exec("queue.clear", { playerId: this.playerId });
	public shuffle = () => this.bus.exec("queue.shuffle", { playerId: this.playerId });

	public toJSON(): object {
		return {
			tracks: this.tracks.slice(),
			current: this.currentTrack,
			history: this.past.slice(),
			size: this.tracks.length,
			loopMode: this.loopMode,
			autoPlay: this.autoPlayOn,
			willNext: this.willNext,
			relatedTracks: this.suggestions.slice(),
		};
	}

	public bump(clearWillNext = true): void {
		this.version++;
		if (clearWillNext && this.tracks.length > 0 && this.willNext) {
			this.willNext = null;
		}
		this.bus.emit(this.playerId, "queue.changed", {
			size: this.tracks.length,
			currentTrack: this.currentTrack,
			loopMode: this.loopMode,
			autoPlay: this.autoPlayOn,
			version: this.version,
		});
	}

	/** Used by `player.restoreState()`: assigns the saved values without autoplay side effects. */
	public restore(session: PlayerSession): void {
		this.tracks = Array.isArray(session.queue) ? session.queue.slice() : [];
		this.currentTrack = session.currentTrack ?? null;
		this.restoredPosition = typeof session.position === "number" && session.position > 0 ? session.position : 0;
		this.loopMode = session.loopMode ?? "off";
		this.autoPlayOn = Boolean(session.autoPlay);
	}

	public setAutoPlayNow(enabled: boolean): boolean {
		this.autoPlayOn = Boolean(enabled);
		if (this.autoPlayOn && this.tracks.length === 0 && !this.willNext) {
			const candidate = this.pickAutoPlayCandidate();
			if (candidate) this.announceNext(candidate);
		} else if (!this.autoPlayOn) {
			this.willNext = null;
		}
		return this.autoPlayOn;
	}

	/** The four modes exclude each other: `autoplay` turns loop off, any loop mode turns autoplay off. */
	public setLoopNow(mode: LoopMode | "autoplay"): LoopMode | "autoplay" {
		const loopMode: LoopMode = mode === "autoplay" ? "off" : mode;
		const autoPlay = mode === "autoplay";
		if (loopMode === this.loopMode && autoPlay === this.autoPlayOn) return mode;
		if (loopMode !== this.loopMode) this.willNext = null;
		this.loopMode = loopMode;
		this.setAutoPlayNow(autoPlay);
		this.bump();
		return mode;
	}

	/** Adds resolved tracks from a play flow; the first one becomes current when nothing is playing. */
	public enqueueNow(toAdd: Track[], position: "end" | "front", alreadyPlaying = false): Track | undefined {
		this.assertRoom(toAdd.length, "Adding");
		let rest = toAdd;
		let promoted: Track | undefined;
		if (!this.currentTrack && !alreadyPlaying) {
			[promoted, ...rest] = toAdd;
			this.currentTrack = promoted;
		}
		if (position === "front") this.tracks.unshift(...rest);
		else this.tracks.push(...rest);
		this.bump();
		this.emitAdded(toAdd);
		return promoted;
	}

	public insertNow(list: Track[], index?: number): number {
		if (list.length === 0) return this.tracks.length;
		this.assertRoom(list.length, "Inserting");
		this.tracks.splice(this.clampIndex(index), 0, ...list);
		this.bump();
		this.emitAdded(list);
		return this.tracks.length;
	}

	public removeNow(index: number): Track | null {
		if (!this.isValidIndex(index)) return null;
		const [removed] = this.tracks.splice(index, 1);
		this.bump();
		if (removed) this.bus.emit(this.playerId, "queue.remove", { track: removed, index }, "QueueController");
		return removed ?? null;
	}

	public clearNow(): void {
		this.tracks = [];
		this.willNext = null;
		this.bump();
	}

	public clearCurrentNow(): void {
		if (this.currentTrack === null) return;
		this.currentTrack = null;
		this.bump();
	}

	public shuffleNow(): void {
		for (let i = this.tracks.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[this.tracks[i], this.tracks[j]] = [this.tracks[j], this.tracks[i]];
		}
		this.bump();
	}

	public addRelatedNow(incoming: Track[]): Track[] {
		if (incoming.length === 0) {
			this.bus.logLine("debug", `[QueueController] queue.addRelated skipped (player=${this.playerId}, incoming=0)`);
			return this.suggestions;
		}
		const seen = new Set(this.suggestions.map((t) => t.url || t.id));
		let added = 0;
		for (const t of incoming) {
			const key = t.url || t.id;
			if (!seen.has(key)) {
				seen.add(key);
				this.suggestions.push(t);
				added++;
			}
		}
		if (this.suggestions.length > MAX_RELATED_SIZE) this.suggestions.splice(0, this.suggestions.length - MAX_RELATED_SIZE);
		this.bus.logLine(
			"debug",
			`[QueueController] ` +
				`queue.addRelated (player=${this.playerId}, incoming=${incoming.length}, added=${added}, total=${this.suggestions.length})`,
		);
		return this.suggestions;
	}

	/** Predicts the autoplay track (`next.compute`). */
	public computeNext(startVersion = this.version): Track | null {
		// Re-check queue version to avoid race with concurrent queue modifications
		if (this.version !== startVersion || this.tracks.length > 0 || !this.autoPlayOn) {
			this.willNext = null;
			const reason =
				this.version !== startVersion ? "queue-changed"
				: this.tracks.length > 0 ? `queue-nonempty(${this.tracks.length})`
				: "autoPlay=false";
			this.bus.logLine("debug", `[QueueController] next.compute -> null (player=${this.playerId}, reason=${reason})`);
			return null;
		}
		const candidate = this.pickAutoPlayCandidate();
		this.bus.logLine("debug", `[QueueController] next.compute -> "${candidate?.title ?? "null"}" (player=${this.playerId})`);
		if (candidate) this.announceNext(candidate);
		else this.willNext = null;
		return candidate;
	}

	/** Peeks at the next track without modifying the queue (`next.peek`). */
	public peekNext(): Track | null {
		if (this.loopMode === "track" && this.currentTrack) return this.currentTrack;
		if (this.tracks.length > 0) return this.tracks[0];
		if (this.autoPlayOn) return this.willNext ?? this.pickAutoPlayCandidate(this.currentTrack);
		return null;
	}

	/** Advances to the next track (`next.pick`). */
	public pickNext(ignoreLoop = false, skipIndex?: number): Track | null {
		const who = `player=${this.playerId}`;
		if (!ignoreLoop && this.loopMode === "track" && this.currentTrack) {
			this.bus.logLine("debug", `[QueueController] next.pick -> "${this.currentTrack.title}" (${who}, source=loop:track)`);
			return this.currentTrack;
		}

		const previous = this.currentTrack;
		if (previous) {
			this.pushHistory(previous);
			if (this.loopMode === "queue") this.tracks.push(previous);
		}

		if (typeof skipIndex === "number" && Number.isFinite(skipIndex) && skipIndex > 0) {
			const idx = Math.floor(skipIndex);
			if (idx < this.tracks.length) this.tracks.splice(0, idx);
		}

		let next = this.tracks.shift() ?? null;
		let source = "queue";
		if (!next && this.autoPlayOn) {
			next = this.willNext ?? this.pickAutoPlayCandidate(previous);
			this.willNext = null;
			source = "autoPlay";
		}
		this.currentTrack = next;
		this.bump();
		this.bus.logLine(
			"debug",
			`[QueueController] ${
				next ?
					`next.pick -> "${next.title}" (${who}, source=${source}, remaining=${this.tracks.length})`
				:	`next.pick -> null (${who}, queue empty, autoPlay=${this.autoPlayOn})`
			}`,
		);
		return next;
	}

	/** Steps back in history (`queue.previous`). */
	public previousNow(): Track | null {
		const prev = this.past.pop();
		if (!prev) return null;
		if (this.loopMode === "queue" && this.tracks.length > 0) {
			const last = this.tracks[this.tracks.length - 1];
			if (last === prev || (last.url === prev.url && last.id === prev.id)) this.tracks.pop();
		}
		if (this.currentTrack) this.tracks.unshift(this.currentTrack);
		this.currentTrack = prev;
		this.bump();
		return prev;
	}

	protected pushHistory(track: Track | null): void {
		if (!track) return;
		this.past.push(track);
		if (this.past.length > MAX_HISTORY_SIZE) this.past.splice(0, this.past.length - MAX_HISTORY_SIZE);
	}

	protected assertRoom(count: number, verb: "Adding" | "Inserting"): void {
		if (this.tracks.length + count > MAX_QUEUE_SIZE) {
			throw new Error(`${verb} ${count} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
		}
	}

	protected clampIndex(index?: number): number {
		const raw = index ?? this.tracks.length;
		return Number.isFinite(raw) ? Math.max(0, Math.min(Math.floor(raw), this.tracks.length)) : this.tracks.length;
	}

	protected isValidIndex(index: number): boolean {
		return Number.isInteger(index) && index >= 0 && index < this.tracks.length;
	}

	private announceNext(track: Track): void {
		this.willNext = track;
		this.bus.emit(this.playerId, "willPlay", { track, relatedTracks: this.suggestions.slice() }, "QueueController");
	}

	private emitAdded(list: Track[]): void {
		if (list.length === 1) this.bus.emit(this.playerId, "queue.add", { track: list[0] }, "QueueController");
		else this.bus.emit(this.playerId, "queue.addList", { tracks: list }, "QueueController");
	}

	private pickAutoPlayCandidate(reference?: Track | null): Track | null {
		if (this.suggestions.length === 0) return null;
		const ref = reference ?? this.currentTrack;
		return (
			this.suggestions.find((t) => t.url !== ref?.url && !this.past.some((h) => h.url === t.url)) ?? this.suggestions[0] ?? null
		);
	}
}
