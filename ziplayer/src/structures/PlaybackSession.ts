import type { AudioResource } from "@discordjs/voice";
import type { Track, PlaybackSessionStatus, PlaybackSessionSnapshot, PlayerSessionId } from "../types";
import { createPlayerSessionId } from "./Bus";
import type { Bus } from "./Bus";
import { readPlayerNamespace } from "./PlayerDataRegistry";
import { PLAYER_QUERY } from "./BusContract";

/** Snapshot used as a fallback when an event needs a session but none is active. */
export function createIdleSnapshot(): PlaybackSessionSnapshot {
	return { id: 0, track: null, resource: null, status: "idle", position: null, startedAt: null };
}

/** Returns the player's current playback session, or `null` when none exists. */
export function queryPlaybackSession(bus: Bus, playerId: string): PlaybackSession | null {
	const state = readPlayerNamespace<{ session?: PlaybackSession | null }>(bus, playerId, "controller.playbackSession.states");
	if (state !== undefined) return state.session ?? null;
	return bus.querySync(playerId, PLAYER_QUERY.playbackSessionInternal) ?? null;
}

/**
 * Owns the lifecycle state of one active playback operation.
 *
 * A session is the concurrency token for every asynchronous playback step.
 * Once destroyed, work associated with this session must be discarded before
 * it can mutate playback state.
 */
export class PlaybackSession {
	private static nextId = 0;

	public readonly id = ++PlaybackSession.nextId;
	/** Correlation identity shared with PlayerMessageContext. */
	public readonly sessionId: PlayerSessionId = createPlayerSessionId();
	public readonly abortController = new AbortController();
	public track: Track | null = null;
	public resource: AudioResource | null = null;
	public status: PlaybackSessionStatus = "idle";
	public position: number | null = null;
	private playbackOffset = 0;
	public startedAt: number | null = null;

	public get signal(): AbortSignal {
		return this.abortController.signal;
	}

	public isActive(): boolean {
		return !this.signal.aborted && this.status !== "destroyed" && this.status !== "ended" && this.status !== "stopped";
	}

	public owns(operationSessionId: number): boolean {
		return this.id === operationSessionId && this.isActive();
	}

	public ownsContext(sessionId?: PlayerSessionId, signal?: AbortSignal): boolean {
		return this.isActive() && (!sessionId || this.sessionId === sessionId) && (!signal || this.signal === signal);
	}

	public begin(track: Track): void {
		if (this.signal.aborted) throw new Error("Cannot begin an aborted playback session");
		this.track = track;
		this.resource = null;
		this.position = 0;
		this.playbackOffset = 0;
		this.startedAt = null;
		this.status = "loading";
	}

	public setResource(resource: AudioResource | null): void {
		if (!this.isActive()) return;
		this.resource = resource;
	}

	public setPlaybackOffset(position: number): void {
		if (!this.isActive()) return;
		this.playbackOffset = Math.max(0, position);
	}

	public getPlaybackOffset(): number {
		return this.playbackOffset;
	}

	public markPlaying(position = this.position ?? 0): void {
		if (!this.isActive()) return;
		this.position = position;
		this.startedAt ??= Date.now();
		this.status = "playing";
	}

	public markPaused(position = this.position ?? 0): void {
		if (!this.isActive()) return;
		this.position = position;
		this.status = "paused";
	}

	public markStopped(): void {
		if (this.signal.aborted) return;
		this.status = "stopped";
	}

	public markEnded(): void {
		if (this.signal.aborted) return;
		this.status = "ended";
	}

	public updatePosition(position: number): void {
		if (!this.isActive()) return;
		this.position = Math.max(0, position);
	}

	public destroy(): void {
		if (!this.abortController.signal.aborted) this.abortController.abort();
		this.status = "destroyed";
		this.resource = null;
	}

	public snapshot(): PlaybackSessionSnapshot {
		return {
			id: this.id,
			track: this.track,
			resource: this.resource,
			status: this.status,
			position: this.position,
			startedAt: this.startedAt,
		};
	}
}
