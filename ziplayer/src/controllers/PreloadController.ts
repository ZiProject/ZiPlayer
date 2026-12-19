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

	public dispose(): void {
		this.b.dispose();
		for (const id of [...this.cache.keys()]) this.detach(id);
	}

	private register(): void {
		this.b.reg(
			"preload.run",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				if (ctx.input?.player?.options?.preload?.enabled === false) return;
				const qEntry = this.queue.get(playerId);
				const target = qEntry?.tracks[0] ?? qEntry?.willNext ?? null;
				if (!target) return;
				const existing = this.cache.get(playerId);
				if (existing && (existing.track.url === target.url || existing.track.id === target.id)) return;
				this.detach(playerId);
				const res = await ctx.try<StreamInfo>("stream.get", { playerId, track: target }, { mode: "first" });
				if (res.ok && res.value) {
					this.cache.set(playerId, { track: target, stream: res.value });
					this.b.emit(playerId, "preload.ready", { track: target });
				}
			},
			{ optional: true },
		);

		this.b.reg(
			"preload.cancel",
			(ctx: ExecContext<{ playerId?: string }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (playerId) this.detach(playerId);
			},
			{ optional: true },
		);
	}
}
