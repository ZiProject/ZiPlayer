import type { Bus, ExecContext } from "../bus";
import type { SearchResult, Track, TrackMiddleware } from "../types";
import type { PlayFlowState } from "./types";

/**
 * Normalizes `search.resolve` results into `state.tracks` / `state.track` and runs `trackMiddleware` in `track.load`.
 */
export class ResolveController {
	private readonly middlewares = new Map<string, TrackMiddleware[]>();
	private managerMiddlewares: TrackMiddleware[] = [];

	public constructor(
		private readonly bus: Bus,
		managerMiddlewares: TrackMiddleware[] = [],
	) {
		this.managerMiddlewares = managerMiddlewares;
		this.register();
	}

	public setManagerMiddlewares(middlewares: TrackMiddleware[]): void {
		this.managerMiddlewares = middlewares;
	}

	public attach(playerId: string, middlewares: TrackMiddleware[] = []): void {
		this.middlewares.set(playerId, middlewares);
	}

	public detach(playerId: string): void {
		this.middlewares.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const mw = this.middlewares.get(oldId);
		if (!mw) return;
		this.middlewares.delete(oldId);
		this.middlewares.set(newId, mw);
	}

	public dispose(): void {
		this.bus.unregOwner("ResolveController");
		this.middlewares.clear();
	}

	private async applyMiddleware(track: Track, playerId?: string): Promise<Track> {
		const list = [...this.managerMiddlewares, ...(playerId ? (this.middlewares.get(playerId) ?? []) : [])];
		let current = track;
		for (const mw of list) {
			const updated = await mw(current, { playerId: playerId ?? "" });
			if (updated && typeof updated === "object") {
				current = updated;
			}
		}
		return current;
	}

	private register(): void {
		this.bus.on(
			"player.created",
			(payload: { trackMiddlewares?: TrackMiddleware[] | TrackMiddleware | undefined } | undefined, meta) => {
				if (!meta || !meta.playerId) return;
				if (payload?.trackMiddlewares) {
					const middlewares = Array.isArray(payload.trackMiddlewares) ? payload.trackMiddlewares : [payload.trackMiddlewares];
					this.attach(meta.playerId, middlewares);
				}
			},
		);

		// Stage "after" on search.resolve: hydrate state.tracks / state.track from the winning SearchResult
		this.bus.register(
			"ResolveController",
			"search.resolve",
			(ctx: ExecContext<PlayFlowState>) => {
				const state = ctx.input;
				if (!state || typeof state !== "object") return undefined;
				if (Array.isArray(state.tracks) && state.tracks.length > 0) return undefined;
				const last = [...ctx.results]
					.reverse()
					.find((r): r is SearchResult => Boolean(r && typeof r === "object" && Array.isArray((r as SearchResult).tracks)));
				if (!last || last.tracks.length === 0) return undefined;
				const reqBy = state.requestedBy ?? state.options?.requestedBy;
				const tracks = last.tracks.map((t) => (reqBy !== undefined && !t.requestedBy ? { ...t, requestedBy: reqBy } : t));
				state.playlist = last.playlist ?? null;
				if (last.playlist) {
					state.tracks = tracks;
					state.track = tracks[0];
				} else {
					state.tracks = [tracks[0]];
					state.track = tracks[0];
				}
				return last;
			},
			{ stage: "after", priority: -100 },
		);

		this.bus.register("ResolveController", "track.load", async (ctx: ExecContext<PlayFlowState>) => {
			const state = ctx.input;
			const track = state?.track;
			if (!track) return undefined;
			const playerId = ctx.playerId ?? state.playerId;
			this.bus.emit(playerId ?? "", "track.loading", { track }, "ResolveController");
			const loaded = await this.applyMiddleware(track, playerId);
			if (state) state.track = loaded;
			return loaded;
		});
	}
}
