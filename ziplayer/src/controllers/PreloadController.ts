import type { Bus, ExecContext } from "../bus";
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
	private readonly cache = new Map<string, PreloadEntry>();

	public constructor(
		private readonly bus: Bus,
		private readonly queue: QueueController,
	) {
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
		this.bus.unregOwner("PreloadController");
		for (const id of [...this.cache.keys()]) this.detach(id);
	}

	private register(): void {
		this.bus.register(
			"PreloadController",
			"stream.get",
			(ctx: ExecContext<PlayFlowState & { usePreload?: boolean }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const track = ctx.input?.track;
				if (!playerId || !track) return undefined;
				if (ctx.input?.usePreload === false) return undefined;
				if (typeof ctx.input?.position === "number" && ctx.input.position > 0) return undefined;
				const cached = this.take(playerId, track);
				if (cached) {
					this.bus.logLine("debug", "[PreloadController] " + `stream.get preload hit "${track.title}" (player=${playerId})`);
					return cached;
				}
				return undefined;
			},
			{ id: "stream.get:preload", stage: "main", priority: 1_000_000, optional: true },
		);

		this.bus.register(
			"PreloadController",
			"preload.run",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const playerOpts = ctx.input?.player?.options;
				if (playerOpts?.lowPerformance || playerOpts?.preload?.enabled === false) {
					this.bus.logLine(
						"debug",
						"[PreloadController] " +
							`preload.run skipped (player=${playerId}, ${playerOpts?.lowPerformance ? "lowPerformance" : "preload disabled"})`,
					);
					return;
				}
				const qEntry = this.queue.get(playerId);
				const target = qEntry?.tracks[0] ?? qEntry?.willNext ?? null;
				if (!target) {
					this.bus.logLine("debug", "[PreloadController] " + `preload.run skipped (player=${playerId}, no next track)`);
					return;
				}
				const existing = this.cache.get(playerId);
				if (existing && (existing.track.url === target.url || existing.track.id === target.id)) {
					this.bus.logLine(
						"debug",
						"[PreloadController] " + `preload.run skipped (player=${playerId}, already cached "${target.title}")`,
					);
					return;
				}
				this.detach(playerId);
				this.bus.logLine("debug", "[PreloadController] " + `preload.run fetching "${target.title}" (player=${playerId})`);
				const res = await ctx.try<StreamInfo>(
					"stream.get",
					{ playerId, player: ctx.input?.player, track: target, usePreload: false },
					{ mode: "first" },
				);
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
					this.bus.logLine("debug", "[PreloadController] " + `preload.run ready "${target.title}" (player=${playerId})`);
					this.bus.emit(playerId, "preload.ready", { track: target }, "PreloadController");
				} else {
					this.bus.logLine(
						"debug",
						"[PreloadController] " + `preload.run miss "${target.title}" (player=${playerId}, ok=${res.ok})`,
					);
				}
			},
			{ optional: true },
		);

		this.bus.register(
			"PreloadController",
			"preload.cancel",
			(ctx: ExecContext<{ playerId?: string }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (playerId) {
					const had = this.cache.has(playerId);
					this.detach(playerId);
					if (had) this.bus.logLine("debug", "[PreloadController] " + `preload.cancel cleared cache (player=${playerId})`);
				}
			},
			{ optional: true },
		);
	}
}
