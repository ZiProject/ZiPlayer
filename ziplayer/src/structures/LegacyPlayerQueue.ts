import type { LoopMode, LoopModeInput, Track } from "../types";
import { MAX_HISTORY_SIZE, MAX_QUEUE_SIZE, PlayerQueue, parseLoopMode } from "./PlayerQueue";

/** `PlayerQueue` plus the old API, kept until the next major. Delete this file to drop it. */
export class LegacyPlayerQueue extends PlayerQueue {
	private readonly warned = new Set<string>();

	private warn(api: string, replacement: string): void {
		if (this.warned.has(api)) return;
		this.warned.add(api);
		this.bus.logLine("warn", `[ZiPlayer] Deprecated: ${api} is deprecated. ${replacement}`);
	}

	private applyLoop(mode: LoopModeInput): LoopMode | "autoplay" {
		// The old API treated unknown values as "off".
		return this.setLoopNow(parseLoopMode(mode) ?? "off");
	}

	private find(identifier: string | Track): number {
		if (typeof identifier === "string") {
			return this.tracks.findIndex((track) => track.id === identifier || track.url === identifier);
		}
		return this.tracks.findIndex(
			(track) =>
				(track.id !== undefined && identifier.id !== undefined && track.id === identifier.id) ||
				(track.url !== undefined && identifier.url !== undefined && track.url === identifier.url),
		);
	}

	/** @deprecated Use `player.queue.previousTracks` instead. */
	public get history(): Track[] {
		this.warn("player.queue.history", "Use player.queue.previousTracks instead.");
		return this.past.slice();
	}
	/** @deprecated Use `player.queue.relatedTracks` instead. */
	public get related(): Track[] {
		this.warn("player.queue.related", "Use player.queue.relatedTracks instead.");
		return this.suggestions.slice();
	}
	/** @deprecated Use `player.queue.loopMode === "track" ? player.queue.currentTrack : player.queue.tracks[0] ?? null` instead. */
	public get nextTrack(): Track | null {
		this.warn(
			"player.queue.nextTrack",
			'Use player.queue.loopMode === "track" ? player.queue.currentTrack : player.queue.tracks[0] ?? null instead.',
		);
		if (this.loopMode === "track" && this.currentTrack) return this.currentTrack;
		return this.tracks[0] ?? null;
	}
	/** @deprecated Use `player.queue.previousTracks.length` instead. */
	public get previousTracksCount(): number {
		this.warn("player.queue.previousTracksCount", "Use player.queue.previousTracks.length instead.");
		return this.past.length;
	}
	/** @deprecated Use `player.queue.tracks.slice()` instead. */
	public get tracksList(): Track[] {
		this.warn("player.queue.tracksList", "Use player.queue.tracks.slice() instead.");
		return this.tracks.slice();
	}
	/** @deprecated Use `player.queue.tracks.at(-1) ?? null` instead. */
	public get lastTrack(): Track | null {
		this.warn("player.queue.lastTrack", "Use player.queue.tracks.at(-1) ?? null instead.");
		return this.tracks.at(-1) ?? null;
	}
	/** @deprecated Use `player.play(tracks)` or `player.insert(tracks)` instead. */
	public addMultiple = (tracks: Track[]): number => {
		this.warn("player.queue.addMultiple()", "Use player.play(tracks) or player.queue.add(track) instead.");
		if (this.tracks.length + tracks.length > MAX_QUEUE_SIZE) {
			throw new Error(`Adding ${tracks.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
		}
		this.tracks.push(...tracks);
		this.bump();
		if (tracks.length > 0) this.bus.emit(this.playerId, "queue.addList", { tracks }, "QueueController");
		return this.tracks.length;
	};
	/** @deprecated Use `player.insert(tracks, index)` instead. */
	public insertMultiple = (tracks: Track[], index?: number): number => {
		this.warn("player.queue.insertMultiple()", "Use player.insert(tracks, index) instead.");
		if (!Array.isArray(tracks) || tracks.length === 0) return this.tracks.length;
		if (this.tracks.length + tracks.length > MAX_QUEUE_SIZE) {
			throw new Error(`Inserting ${tracks.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
		}
		const rawIdx = index ?? this.tracks.length;
		const position = Number.isFinite(rawIdx) ? Math.max(0, Math.min(Math.floor(rawIdx), this.tracks.length)) : this.tracks.length;
		this.tracks.splice(position, 0, ...tracks);
		this.bump();
		this.bus.emit(this.playerId, "queue.addList", { tracks }, "QueueController");
		return this.tracks.length;
	};
	/** @deprecated Use `player.queue.remove(index)` instead. */
	public removeMultiple = (indices: number[]): Track[] => {
		this.warn("player.queue.removeMultiple()", "Use player.queue.remove(index) instead.");
		const sorted = [...new Set(indices)].sort((a, b) => b - a);
		const removed: Track[] = [];
		for (const index of sorted) {
			if (Number.isInteger(index) && index >= 0 && index < this.tracks.length) {
				const [track] = this.tracks.splice(index, 1);
				if (track) {
					removed.unshift(track);
					this.bus.emit(this.playerId, "queue.remove", { track, index }, "QueueController");
				}
			}
		}
		if (removed.length) this.bump();
		return removed;
	};
	/** @deprecated Use `player.queue.remove(index)` instead. */
	public removeWhere = (predicate: (track: Track, index: number) => boolean): Track[] => {
		this.warn("player.queue.removeWhere()", "Use player.queue.remove(index) instead.");
		const removed: Track[] = [];
		for (let i = this.tracks.length - 1; i >= 0; i--) {
			if (predicate(this.tracks[i], i)) {
				const [track] = this.tracks.splice(i, 1);
				if (track) removed.unshift(track);
			}
		}
		if (removed.length) this.bump();
		return removed;
	};
	/** @deprecated Use `player.skip()` or `player.playNext()` instead. */
	public next = (ignoreLoop = false): Track | null => {
		this.warn("player.queue.next()", "Use player.skip() or player.playNext() instead.");
		if (this.currentTrack && this.loopMode === "track" && !ignoreLoop) {
			this.bump();
			return this.currentTrack;
		}
		this.pushHistory(this.currentTrack);
		let next = this.tracks.shift() ?? null;
		if (!next && this.loopMode === "queue" && !ignoreLoop) {
			next = this.past.shift() ?? null;
		}
		if (!next && this.loopMode === "track" && ignoreLoop) {
			this.currentTrack = null;
			this.bump();
			return null;
		}
		this.currentTrack = next;
		this.bump();
		return next;
	};
	/** @deprecated Internal queue rollback helper; no longer needed. */
	public restoreNext = (previousCurrent: Track | null, nextTrack: Track | null): void => {
		this.warn("player.queue.restoreNext()", "Internal queue rollback helper is no longer needed.");
		if (this.currentTrack === previousCurrent) return;
		if (this.currentTrack !== nextTrack) return;
		if (nextTrack) this.tracks.unshift(nextTrack);
		this.currentTrack = previousCurrent;
		if (previousCurrent && this.past.at(-1) === previousCurrent) this.past.pop();
		this.bump();
	};
	/** @deprecated Use `player.previous()` instead. */
	public previous = (): Track | null => {
		this.warn("player.queue.previous()", "Use player.previous() instead.");
		const previous = this.past.pop() ?? null;
		if (!previous) return null;
		if (this.currentTrack) this.tracks.unshift(this.currentTrack);
		this.currentTrack = previous;
		this.bump();
		return previous;
	};
	/** @deprecated Use `player.previous()` instead. */
	public jumpToHistory = (stepsBack: number): Track | null => {
		this.warn("player.queue.jumpToHistory()", "Use player.previous() instead.");
		if (stepsBack <= 0 || stepsBack > this.past.length) return null;
		const targetIndex = this.past.length - stepsBack;
		if (this.currentTrack) this.tracks.unshift(this.currentTrack);
		const tracksAfterTarget = this.past.splice(targetIndex + 1);
		this.currentTrack = this.past.pop() ?? null;
		for (let i = tracksAfterTarget.length - 1; i >= 0; i--) this.tracks.unshift(tracksAfterTarget[i]);
		this.bump();
		return this.currentTrack;
	};
	/** @deprecated Use `player.loop(mode)` instead. */
	public setLoop = (mode: LoopModeInput): LoopMode | "autoplay" => {
		this.warn("player.queue.setLoop()", "Use player.loop(mode) instead.");
		return this.applyLoop(mode);
	};
	/** @deprecated Use `player.loop(mode)` or `player.queue.loopMode` instead. */
	public loop = (mode?: LoopModeInput): LoopMode | "autoplay" => {
		this.warn("player.queue.loop()", "Use player.loop(mode) or player.queue.loopMode instead.");
		return mode === undefined ? this.loopMode : this.applyLoop(mode);
	};
	/** @deprecated Use `player.queue.loopMode !== "off"` instead. */
	public isLooping = (): boolean => {
		this.warn("player.queue.isLooping()", 'Use player.queue.loopMode !== "off" instead.');
		return this.loopMode !== "off";
	};
	/** @deprecated Use `player.queue.loopMode` instead. */
	public getLoopMode = (): LoopMode => {
		this.warn("player.queue.getLoopMode()", "Use player.queue.loopMode instead.");
		return this.loopMode;
	};
	/** @deprecated Use `player.queue.autoPlay = enabled` or `player.autoPlay(enabled)` instead. */
	public setAutoPlay = (enabled: boolean): boolean => {
		this.warn("player.queue.setAutoPlay()", "Use player.queue.autoPlay = enabled or player.autoPlay(enabled) instead.");
		return this.setAutoPlayNow(enabled);
	};
	/** @deprecated Manipulate `player.queue.tracks` or use `remove`/`insert` instead. */
	public move = (fromIndex: number, toIndex: number): boolean => {
		this.warn("player.queue.move()", "Use player.queue.remove() and player.queue.insert() instead.");
		if (fromIndex < 0 || fromIndex >= this.tracks.length || toIndex < 0 || toIndex >= this.tracks.length) return false;
		if (fromIndex === toIndex) return true;
		const [track] = this.tracks.splice(fromIndex, 1);
		this.tracks.splice(toIndex, 0, track);
		this.bump();
		return true;
	};
	/** @deprecated Manipulate `player.queue.tracks` or use `remove`/`insert` instead. */
	public swap = (indexA: number, indexB: number): boolean => {
		this.warn("player.queue.swap()", "Use player.queue.tracks or remove/insert instead.");
		if (indexA < 0 || indexA >= this.tracks.length || indexB < 0 || indexB >= this.tracks.length) return false;
		if (indexA === indexB) return true;
		[this.tracks[indexA], this.tracks[indexB]] = [this.tracks[indexB], this.tracks[indexA]];
		this.bump();
		return true;
	};
	/** @deprecated History is managed automatically by `QueueController`. */
	public clearHistory = (): void => {
		this.warn("player.queue.clearHistory()", "History is managed automatically by QueueController.");
		this.past.length = 0;
		this.bump();
	};
	/** @deprecated Use `player.queue.clear()` or `player.stop()` instead. */
	public reset = (): void => {
		this.warn("player.queue.reset()", "Use player.queue.clear() or player.stop() instead.");
		this.tracks.length = 0;
		this.past.length = 0;
		this.currentTrack = null;
		this.willNext = null;
		this.suggestions.length = 0;
		this.loopMode = "off";
		this.autoPlayOn = false;
		this.bump();
	};
	/** @deprecated Use `player.queue.tracks.slice()` instead. */
	public snapshot = (): Track[] => {
		this.warn("player.queue.snapshot()", "Use player.queue.tracks.slice() instead.");
		return this.tracks.slice();
	};
	/** @deprecated Use `player.queue.tracks.slice()` instead. */
	public getTracks = (): Track[] => {
		this.warn("player.queue.getTracks()", "Use player.queue.tracks.slice() instead.");
		return this.tracks.slice();
	};
	/** @deprecated Use `player.queue.tracks[index] ?? null` instead. */
	public getTrack = (index: number): Track | null => {
		this.warn("player.queue.getTrack()", "Use player.queue.tracks[index] ?? null instead.");
		return this.tracks[index] ?? null;
	};
	/** @deprecated Use `player.queue.tracks.filter(predicate)` instead. */
	public findTracks = (predicate: (track: Track) => boolean): Track[] => {
		this.warn("player.queue.findTracks()", "Use player.queue.tracks.filter(predicate) instead.");
		return this.tracks.filter(predicate);
	};
	/** @deprecated Use `player.queue.tracks.findIndex(...)` instead. */
	public indexOf = (identifier: string | Track): number => {
		this.warn("player.queue.indexOf()", "Use player.queue.tracks.findIndex(...) instead.");
		return this.find(identifier);
	};
	/** @deprecated Use `player.queue.tracks.some(...)` instead. */
	public has = (identifier: string | Track): boolean => {
		this.warn("player.queue.has()", "Use player.queue.tracks.some(...) instead.");
		return this.find(identifier) !== -1;
	};
	/** @deprecated Managed automatically by playback flows. */
	public setCurrent = (track: Track | null): void => {
		this.warn("player.queue.setCurrent()", "Current track is managed automatically by playback flows.");
		this.currentTrack = track;
		this.bump();
	};
	/** @deprecated Managed automatically by playback flows. */
	public setCurrentTrack = (track: Track | null): void => {
		this.warn("player.queue.setCurrentTrack()", "Current track is managed automatically by playback flows.");
		this.currentTrack = track;
		this.bump();
	};
	/** @deprecated Use `player.setWillNext(track)` instead. */
	public setWillNext = (track: Track | null): void => {
		this.warn("player.queue.setWillNext()", "Use player.setWillNext(track) instead.");
		this.willNext = track;
		this.bump(false);
	};
	/** @deprecated Use `player.setWillNext(null)` instead. */
	public clearWillNext = (): void => {
		this.warn("player.queue.clearWillNext()", "Use player.setWillNext(null) instead.");
		this.willNext = null;
		this.bump(false);
	};
	/** @deprecated Use `player.queue.willNext` or `player.setWillNext(track)` instead. */
	public willNextTrack = (track?: Track): Track | null => {
		this.warn("player.queue.willNextTrack()", "Use player.queue.willNext or player.setWillNext(track) instead.");
		if (track !== undefined) {
			this.willNext = track;
			this.bump(false);
		}
		return this.willNext;
	};
	/** @deprecated Managed via `queue.addRelated` bus operation. */
	public setRelated = (tracks: Track[]): void => {
		this.warn("player.queue.setRelated()", "Related tracks are managed via queue.addRelated.");
		this.suggestions = tracks.slice();
		this.bump();
	};
	/** @deprecated Use `player.queue.relatedTracks` instead. */
	public relatedTracksState = (tracks?: Track[]): Track[] => {
		this.warn("player.queue.relatedTracksState()", "Use player.queue.relatedTracks instead.");
		if (tracks !== undefined) {
			this.suggestions = tracks.slice();
			this.bump();
		}
		return this.suggestions.slice();
	};
	/** @deprecated Use `player.restoreState(session)` instead. */
	public fromJSON = (state: any): void => {
		this.warn("player.queue.fromJSON()", "Use player.restoreState(session) instead.");
		if (!state || typeof state !== "object") throw new TypeError("Invalid queue state");
		const tracks =
			Array.isArray(state.tracks) ?
				state.tracks.filter((track: unknown): track is Track => !!track && typeof track === "object")
			:	[];
		const history =
			Array.isArray(state.history) ?
				state.history.filter((track: unknown): track is Track => !!track && typeof track === "object")
			:	[];
		this.tracks = tracks.slice(0, MAX_QUEUE_SIZE);
		this.past = history.slice(-MAX_HISTORY_SIZE);
		this.currentTrack =
			state.current && typeof state.current === "object" ? state.current
			: state.currentTrack && typeof state.currentTrack === "object" ? state.currentTrack
			: null;
		this.willNext = state.willNext && typeof state.willNext === "object" ? state.willNext : null;
		this.suggestions =
			Array.isArray(state.relatedTracks) ?
				state.relatedTracks
					.filter((track: unknown): track is Track => !!track && typeof track === "object")
					.slice(0, MAX_QUEUE_SIZE)
			:	[];
		this.loopMode = state.loopMode === "off" || state.loopMode === "track" || state.loopMode === "queue" ? state.loopMode : "off";
		this.autoPlayOn = state.autoPlay === true;
		this.bump();
	};
}
