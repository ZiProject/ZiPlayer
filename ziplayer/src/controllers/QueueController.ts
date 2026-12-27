import type { Bus, BusOwner, ExecContext } from "../bus";
import type { LoopMode, Track } from "../types";
import type { PlayFlowState } from "./types";

export interface QueueEntry {
	tracks: Track[];
	history: Track[];
	currentTrack: Track | null;
	willNext: Track | null;
	related: Track[];
	loopMode: LoopMode;
	autoPlay: boolean;
	version: number;
	restoredPosition?: number;
}

const MAX_HISTORY_SIZE = 200;
const MAX_QUEUE_SIZE = 1000;

function createEmptyEntry(): QueueEntry {
	return {
		tracks: [],
		history: [],
		currentTrack: null,
		willNext: null,
		related: [],
		loopMode: "off",
		autoPlay: false,
		version: 0,
	};
}

/**
 * Owns per-player queue state, history, loop mode, autoplay, and `willNext` prediction.
 */
export class QueueController {
	private readonly b: BusOwner;
	private readonly queues = new Map<string, QueueEntry>();

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("QueueController");
		this.register();
	}

	public ensure(playerId: string): QueueEntry {
		let entry = this.queues.get(playerId);
		if (!entry) {
			entry = createEmptyEntry();
			this.queues.set(playerId, entry);
		}
		return entry;
	}

	public get(playerId: string): QueueEntry | undefined {
		return this.queues.get(playerId);
	}

	public detach(playerId: string): void {
		this.queues.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const entry = this.queues.get(oldId);
		if (!entry) return;
		this.queues.delete(oldId);
		this.queues.set(newId, entry);
	}

	public dispose(): void {
		this.b.dispose();
		this.queues.clear();
	}

	private bump(playerId: string, entry: QueueEntry): void {
		entry.version++;
		if (entry.tracks.length > 0 && entry.willNext) {
			entry.willNext = null;
		}
		this.b.emit(playerId, "queue.changed", {
			size: entry.tracks.length,
			currentTrack: entry.currentTrack,
			loopMode: entry.loopMode,
			autoPlay: entry.autoPlay,
			version: entry.version,
		});
	}

	private pickAutoPlayCandidate(entry: QueueEntry, reference?: Track | null): Track | null {
		if (entry.related.length === 0) return null;
		const ref = reference ?? entry.currentTrack;
		return (
			entry.related.find((t) => t.url !== ref?.url && !entry.history.some((h) => h.url === t.url)) ?? entry.related[0] ?? null
		);
	}

	public setAutoPlay(playerId: string, enabled: boolean): boolean {
		const entry = this.ensure(playerId);
		entry.autoPlay = Boolean(enabled);
		if (entry.autoPlay && entry.tracks.length === 0 && !entry.willNext) {
			const candidate = this.pickAutoPlayCandidate(entry);
			if (candidate) {
				entry.willNext = candidate;
				this.b.emit(playerId, "willPlay", { track: candidate, relatedTracks: entry.related.slice() });
			}
		} else if (!entry.autoPlay) {
			entry.willNext = null;
		}
		return entry.autoPlay;
	}

	private pushHistory(entry: QueueEntry, track: Track | null): void {
		if (!track) return;
		entry.history.push(track);
		if (entry.history.length > MAX_HISTORY_SIZE) {
			entry.history.splice(0, entry.history.length - MAX_HISTORY_SIZE);
		}
	}

	private enqueueTracks(playerId: string, state: PlayFlowState | undefined, position: "end" | "front"): number | undefined {
		const entry = this.ensure(playerId);
		if (state?.searchResult && (!Array.isArray(state.tracks) || state.tracks.length === 0)) {
			const sr = state.searchResult;
			const reqBy = state.requestedBy ?? state.options?.requestedBy;
			const srTracks: Track[] = (sr.tracks ?? []).map((t: Track) =>
				reqBy !== undefined && !t.requestedBy ? { ...t, requestedBy: reqBy } : t,
			);
			state.playlist = sr.playlist ?? null;
			if (sr.playlist) {
				state.tracks = srTracks;
				state.track = srTracks[0];
			} else if (srTracks.length > 0) {
				state.tracks = [srTracks[0]];
				state.track = srTracks[0];
			}
		}
		const toAdd: Track[] =
			Array.isArray(state?.tracks) && state.tracks.length > 0 ? state.tracks
			: state?.track ? [state.track]
			: [];
		if (toAdd.length === 0) return undefined;

		if (entry.tracks.length + toAdd.length > MAX_QUEUE_SIZE) {
			throw new Error(`Adding ${toAdd.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
		}

		// If nothing is currently playing and queue was empty, first track becomes currentTrack
		if (!entry.currentTrack && !state?.alreadyPlaying) {
			const [first, ...rest] = toAdd;
			entry.currentTrack = first;
			if (state) state.track = first;
			if (rest.length > 0) {
				if (position === "front") entry.tracks.unshift(...rest);
				else entry.tracks.push(...rest);
			}
		} else if (position === "front") {
			entry.tracks.unshift(...toAdd);
		} else {
			entry.tracks.push(...toAdd);
		}

		this.bump(playerId, entry);
		if (state) state.queueVersion = entry.version;
		if (toAdd.length === 1) {
			this.b.emit(playerId, "queue.add", { track: toAdd[0] });
		} else {
			this.b.emit(playerId, "queue.addList", { tracks: toAdd });
		}
		return entry.tracks.length;
	}

	private register(): void {
		this.b.on("player.created", (_payload, meta) => {
			if (meta.playerId) this.ensure(meta.playerId);
		});

		this.b.reg("queue.add", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			return this.enqueueTracks(playerId, ctx.input, "end");
		});

		this.b.reg("queue.addNext", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			return this.enqueueTracks(playerId, ctx.input, "front");
		});

		this.b.reg("queue.insert", (ctx: ExecContext<{ playerId?: string; track?: Track; tracks?: Track[]; index?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return 0;
			const entry = this.ensure(playerId);
			const list = ctx.input?.tracks ?? (ctx.input?.track ? [ctx.input.track] : []);
			if (list.length === 0) return entry.tracks.length;
			if (entry.tracks.length + list.length > MAX_QUEUE_SIZE) {
				throw new Error(`Inserting ${list.length} tracks would exceed queue size limit (${MAX_QUEUE_SIZE})`);
			}
			const rawIdx = ctx.input?.index ?? entry.tracks.length;
			const idx = Number.isFinite(rawIdx) ? Math.max(0, Math.min(Math.floor(rawIdx), entry.tracks.length)) : entry.tracks.length;
			entry.tracks.splice(idx, 0, ...list);
			this.bump(playerId, entry);
			if (list.length === 1) this.b.emit(playerId, "queue.add", { track: list[0] });
			else this.b.emit(playerId, "queue.addList", { tracks: list });
			return entry.tracks.length;
		});

		this.b.reg("queue.remove", (ctx: ExecContext<{ playerId?: string; index: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const entry = this.ensure(playerId);
			const idx = ctx.input?.index ?? -1;
			if (!Number.isInteger(idx) || idx < 0 || idx >= entry.tracks.length) return null;
			const [removed] = entry.tracks.splice(idx, 1);
			this.bump(playerId, entry);
			if (removed) this.b.emit(playerId, "queue.remove", { track: removed, index: idx });
			return removed ?? null;
		});

		this.b.reg("queue.clear", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const entry = this.ensure(playerId);
			entry.tracks = [];
			entry.willNext = null;
			this.bump(playerId, entry);
		});

		this.b.reg("queue.clearCurrent", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const entry = this.queues.get(playerId);
			if (!entry || entry.currentTrack === null) return;
			entry.currentTrack = null;
			this.bump(playerId, entry);
		});

		this.b.reg("queue.shuffle", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const entry = this.ensure(playerId);
			for (let i = entry.tracks.length - 1; i > 0; i--) {
				const j = Math.floor(Math.random() * (i + 1));
				[entry.tracks[i], entry.tracks[j]] = [entry.tracks[j], entry.tracks[i]];
			}
			this.bump(playerId, entry);
		});

		this.b.reg("queue.loop", (ctx: ExecContext<{ playerId?: string; mode: LoopMode }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return "off";
			const entry = this.ensure(playerId);
			entry.loopMode = ctx.input?.mode ?? "off";
			this.bump(playerId, entry);
			return entry.loopMode;
		});

		this.b.reg("queue.addRelated", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const entry = this.ensure(playerId);
			const incoming = Array.isArray(ctx.input?.related) ? ctx.input.related : [];
			if (incoming.length === 0) {
				this.b.debug(`queue.addRelated skipped (player=${playerId}, incoming=0)`);
				return entry.related;
			}
			const seen = new Set(entry.related.map((t) => t.url || t.id));
			let added = 0;
			for (const t of incoming) {
				const key = t.url || t.id;
				if (!seen.has(key)) {
					seen.add(key);
					entry.related.push(t);
					added++;
				}
			}
			if (entry.related.length > 50) entry.related.splice(0, entry.related.length - 50);
			this.b.debug(
				`queue.addRelated (player=${playerId}, incoming=${incoming.length}, added=${added}, total=${entry.related.length})`,
			);
			return entry.related;
		});

		this.b.reg("next.compute", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const entry = this.ensure(playerId);
			const startVersion = ctx.input?.queueVersion ?? entry.version;
			// Re-check queue version to avoid race with concurrent queue modifications
			if (entry.version !== startVersion || entry.tracks.length > 0 || !entry.autoPlay) {
				entry.willNext = null;
				const reason =
					entry.version !== startVersion ? "queue-changed"
					: entry.tracks.length > 0 ? `queue-nonempty(${entry.tracks.length})`
					: "autoPlay=false";
				this.b.debug(`next.compute -> null (player=${playerId}, reason=${reason})`);
				return null;
			}
			const candidate = this.pickAutoPlayCandidate(entry);
			entry.willNext = candidate;
			this.b.debug(`next.compute -> "${candidate?.title ?? "null"}" (player=${playerId})`);
			if (candidate) {
				this.b.emit(playerId, "willPlay", { track: candidate, relatedTracks: entry.related.slice() });
			}
			return candidate;
		});

		this.b.reg("next.pick", (ctx: ExecContext<{ playerId?: string; ignoreLoop?: boolean; index?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const entry = this.ensure(playerId);
			const ignoreLoop = Boolean(ctx.input?.ignoreLoop);
			const skipIndex = ctx.input?.index;

			if (!ignoreLoop && entry.loopMode === "track" && entry.currentTrack) {
				this.b.debug(`next.pick -> "${entry.currentTrack.title}" (player=${playerId}, source=loop:track)`);
				return entry.currentTrack;
			}

			const previous = entry.currentTrack;
			if (previous) {
				this.pushHistory(entry, previous);
				if (entry.loopMode === "queue") {
					entry.tracks.push(previous);
				}
			}

			if (typeof skipIndex === "number" && Number.isFinite(skipIndex) && skipIndex > 0) {
				const idx = Math.floor(skipIndex);
				if (idx < entry.tracks.length) {
					entry.tracks.splice(0, idx);
				}
			}

			if (entry.tracks.length > 0) {
				const next = entry.tracks.shift()!;
				entry.currentTrack = next;
				this.bump(playerId, entry);
				this.b.debug(`next.pick -> "${next.title}" (player=${playerId}, source=queue, remaining=${entry.tracks.length})`);
				return next;
			}

			if (entry.autoPlay) {
				const next = entry.willNext ?? this.pickAutoPlayCandidate(entry, previous);
				entry.willNext = null;
				if (next) {
					entry.currentTrack = next;
					this.bump(playerId, entry);
					this.b.debug(`next.pick -> "${next.title}" (player=${playerId}, source=autoPlay)`);
					return next;
				}
			}

			entry.currentTrack = null;
			this.bump(playerId, entry);
			this.b.debug(`next.pick -> null (player=${playerId}, queue empty, autoPlay=${entry.autoPlay})`);
			return null;
		});

		this.b.reg("queue.previous", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const entry = this.ensure(playerId);
			const prev = entry.history.pop();
			if (!prev) return null;
			if (entry.loopMode === "queue" && entry.tracks.length > 0) {
				const last = entry.tracks[entry.tracks.length - 1];
				if (last === prev || (last.url === prev.url && last.id === prev.id)) {
					entry.tracks.pop();
				}
			}
			if (entry.currentTrack) {
				entry.tracks.unshift(entry.currentTrack);
			}
			entry.currentTrack = prev;
			this.bump(playerId, entry);
			return prev;
		});
	}
}
