import type { Bus, BusOwner, ExecContext } from "../bus";
import type { StreamInfo, Track } from "../types";
import type { QueueController } from "./QueueController";
import type { PlayFlowState } from "./types";

interface PreloadEntry {
	track: Track;
	stream: StreamInfo;
}

/**
 * Preloads the next predicted track (`preload.run`, `preload.cancel`).
 */
export class PreloadController {
	private readonly b: BusOwner;
	private readonly cache = new Map<string, PreloadEntry>();

	public constructor(
		private readonly bus: Bus,
		private readonly queue: QueueController,
	) {
		this.b = bus.owner("PreloadController");
		this.register();
	}

	public take(playerId: string, track: Track): StreamInfo | null {
		const entry = this.cache.get(playerId);
		if (!entry) return null;
		if (entry.track.url !== track.url && entry.track.id !== track.id) return null;
		this.cache.delete(playerId);
		if (entry.stream.stream && (entry.stream.stream.destroyed || entry.stream.stream.errored)) {
			try {
				void entry.stream.destroy?.();
			} catch {}
			return null;
		}
		return entry.stream;
	}

	public detach(playerId: string): void {
		const entry = this.cache.get(playerId);
		if (entry) {
			try {
				void entry.stream.destroy?.();
			} catch {}
			this.cache.delete(playerId);
		}
	}

	public rekey(oldId: string, newId: string): void {
		const entry = this.cache.get(oldId);
		if (!entry) return;
		this.cache.delete(oldId);
		this.cache.set(newId, entry);
	}

	public dispose(): void {
		this.b.dispose();
		for (const id of [...this.cache.keys()]) this.detach(id);
	}

	private register(): void {
		this.b.reg(
			"stream.get",
			(ctx: ExecContext<PlayFlowState & { usePreload?: boolean }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const track = ctx.input?.track;
				if (!playerId || !track) return undefined;
				if (ctx.input?.usePreload === false) return undefined;
				if (typeof ctx.input?.position === "number" && ctx.input.position > 0) return undefined;
				const cached = this.take(playerId, track);
				if (cached) {
					this.b.debug(`stream.get preload hit "${track.title}" (player=${playerId})`);
					return cached;
				}
				return undefined;
			},
			{ id: "stream.get:preload", stage: "main", priority: 1_000_000, optional: true },
		);

		this.b.reg(
			"preload.run",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				if (ctx.input?.player?.options?.preload?.enabled === false) {
					this.b.debug(`preload.run skipped (player=${playerId}, preload disabled)`);
					return;
				}
				const qEntry = this.queue.get(playerId);
				const target = qEntry?.tracks[0] ?? qEntry?.willNext ?? null;
				if (!target) {
					this.b.debug(`preload.run skipped (player=${playerId}, no next track)`);
					return;
				}
				const existing = this.cache.get(playerId);
				if (existing && (existing.track.url === target.url || existing.track.id === target.id)) {
					this.b.debug(`preload.run skipped (player=${playerId}, already cached "${target.title}")`);
					return;
				}
				this.detach(playerId);
				this.b.debug(`preload.run fetching "${target.title}" (player=${playerId})`);
				const res = await ctx.try<StreamInfo>("stream.get", { playerId, track: target, usePreload: false }, { mode: "first" });
				const sourceTrack = ctx.input?.track;
				const current = this.queue.get(playerId)?.currentTrack;
				const sameTrack =
					!sourceTrack ||
					(current !== null && current !== undefined && (current.id === sourceTrack.id || current.url === sourceTrack.url));
				if (ctx.signal?.aborted || !sameTrack) {
					if (res.ok && res.value) {
						try {
							void res.value.destroy?.();
						} catch {}
					}
					return;
				}
				if (res.ok && res.value) {
					this.cache.set(playerId, { track: target, stream: res.value });
					this.b.debug(`preload.run ready "${target.title}" (player=${playerId})`);
					this.b.emit(playerId, "preload.ready", { track: target });
				} else {
					this.b.debug(`preload.run miss "${target.title}" (player=${playerId}, ok=${res.ok})`);
				}
			},
			{ optional: true },
		);

		this.b.reg(
			"preload.cancel",
			(ctx: ExecContext<{ playerId?: string }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (playerId) {
					const had = this.cache.has(playerId);
					this.detach(playerId);
					if (had) this.b.debug(`preload.cancel cleared cache (player=${playerId})`);
				}
			},
			{ optional: true },
		);
	}
}
