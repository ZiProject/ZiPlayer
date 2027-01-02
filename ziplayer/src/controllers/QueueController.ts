import type { Bus, ExecContext } from "../bus";
import { LegacyPlayerQueue } from "../structures/LegacyPlayerQueue";
import { parseLoopMode, type PlayerQueue } from "../structures/PlayerQueue";
import type { LoopModeInput, Track } from "../types";
import type { PlayFlowState } from "./types";

export type QueueEntry = PlayerQueue;

/**
 * Keeps one `PlayerQueue` per player and maps the queue bus calls to it. All queue rules live in `PlayerQueue`.
 */
export class QueueController {
	private readonly queues = new Map<string, PlayerQueue>();

	public constructor(private readonly bus: Bus) {
		this.register();
	}

	public ensure(playerId: string): PlayerQueue {
		let queue = this.queues.get(playerId);
		if (!queue) {
			queue = new LegacyPlayerQueue(this.bus, playerId);
			this.queues.set(playerId, queue);
		}
		return queue;
	}

	public get(playerId: string): PlayerQueue | undefined {
		return this.queues.get(playerId);
	}

	public detach(playerId: string): void {
		this.queues.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const queue = this.queues.get(oldId);
		if (!queue) return;
		this.queues.delete(oldId);
		queue.playerId = newId;
		this.queues.set(newId, queue);
	}

	public dispose(): void {
		this.bus.unregOwner("QueueController");
		this.queues.clear();
	}

	public setAutoPlay(playerId: string, enabled: boolean): boolean {
		return this.ensure(playerId).setAutoPlayNow(enabled);
	}

	/** Registers a bus call that works on the queue of the player it names. */
	private on<T extends { playerId?: string }>(
		name: string,
		run: (queue: PlayerQueue, input: T) => unknown,
		fallback?: unknown,
	): void {
		this.bus.register("QueueController", name, (ctx: ExecContext<T>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			return playerId ? run(this.ensure(playerId), ctx.input) : fallback;
		});
	}

	private enqueue(queue: PlayerQueue, state: PlayFlowState | undefined, position: "end" | "front"): number | undefined {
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

		const promoted = queue.enqueueNow(toAdd, position, Boolean(state?.alreadyPlaying));
		if (state) {
			if (promoted) state.track = promoted;
			// decided here, not before the (async) search: of two concurrent requests only one may start playback
			state.alreadyPlaying = !promoted;
			state.queueVersion = queue.version;
		}
		return queue.size;
	}

	private register(): void {
		this.bus.on("player.created", (_payload, meta) => {
			if (meta.playerId) this.ensure(meta.playerId);
		});

		this.on<PlayFlowState>("queue.add", (queue, state) => this.enqueue(queue, state, "end"));
		this.on<PlayFlowState>("queue.addNext", (queue, state) => this.enqueue(queue, state, "front"));
		this.on<{ playerId?: string; track?: Track; tracks?: Track[]; index?: number }>(
			"queue.insert",
			(queue, input) => queue.insertNow(input?.tracks ?? (input?.track ? [input.track] : []), input?.index),
			0,
		);
		this.on<{ playerId?: string; index: number }>("queue.remove", (queue, input) => queue.removeNow(input?.index ?? -1), null);
		this.on("queue.clear", (queue) => queue.clearNow());
		// Does not create a queue for a player that has none.
		this.bus.register("QueueController", "queue.clearCurrent", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (playerId) this.queues.get(playerId)?.clearCurrentNow();
		});
		this.on("queue.shuffle", (queue) => queue.shuffleNow());
		this.on<{ playerId?: string; mode: LoopModeInput }>(
			"queue.loop",
			(queue, input) => queue.setLoopNow(parseLoopMode(input?.mode) ?? "off"),
			"off",
		);
		this.on<PlayFlowState>("queue.addRelated", (queue, input) =>
			queue.addRelatedNow(Array.isArray(input?.related) ? input.related : []),
		);
		this.on<PlayFlowState>("next.compute", (queue, input) => queue.computeNext(input?.queueVersion), null);
		this.on("next.peek", (queue) => queue.peekNext(), null);
		this.on<{ playerId?: string; ignoreLoop?: boolean; index?: number }>(
			"next.pick",
			(queue, input) => queue.pickNext(Boolean(input?.ignoreLoop), input?.index),
			null,
		);
		this.on("queue.previous", (queue) => queue.previousNow(), null);
	}
}
