import { type StreamInfo, type Track, type TrackResolveContext, type TrackResolverOptions, normalizeStreamInfo } from "../types";
import type { Bus } from "./Bus";
import { playerDataMap } from "./PlayerDataRegistry";
import { PLAYER_RPC } from "./BusContract";

/**
 * Resolves a Track to a playable stream through the extension/plugin chain, without owning playback.
 *
 * Shared, singleton — created once in `ensureSharedControllers()`. It keeps references to
 * per-player managers owned by StreamController, PluginController and ExtensionController
 * in each player's `data` Map (registered by `attach(playerId, ...)`, released by
 * `detach(playerId)`). `"stream.resolve"` is registered once in the constructor
 * and routes by `ctx.playerId`.
 */
export class TrackResolver {
	private get slots(): Map<string, TrackResolverOptions> {
		return playerDataMap(this.bus, "structure.trackResolver.slots");
	}

	public constructor(private readonly bus: Bus) {
		bus.handle<{ track: Track; fresh?: boolean }, StreamInfo | null>("TrackResolver", PLAYER_RPC.streamResolve, ({ track, fresh }, ctx) =>
			this.resolve(ctx.playerId, track, { fresh }),
		);
	}

	/** Opens a slot for `playerId`. Re-attaching replaces the previous slot. */
	public attach(playerId: string, options: TrackResolverOptions): void {
		if (this.slots.has(playerId)) this.detach(playerId);
		this.slots.set(playerId, options);
	}

	public detach(playerId: string): void {
		this.slots.delete(playerId);
	}

	/** Global shutdown: releases every player's slot. */
	public dispose(): void {
		this.slots.clear();
	}

	public has(playerId: string): boolean {
		return this.slots.has(playerId);
	}

	/** True once `playerId` has been detached (or was never attached) or its own `isDestroyed()` says so. */
	public isDestroyed(playerId: string): boolean {
		const slot = this.slots.get(playerId);
		return !slot || (slot.isDestroyed?.() ?? false);
	}

	public async resolve(
		playerId: string,
		track: Track,
		options?: { fresh?: boolean; context?: TrackResolveContext },
	): Promise<StreamInfo | null> {
		const slot = this.slots.get(playerId);
		if (!slot) throw new Error("No TrackResolver registered for this player");
		const { streamManager, pluginManager, extensionManager } = slot;
		const isDestroyed = () => this.isDestroyed(playerId);
		if (isDestroyed()) throw new Error("PLAYER_DESTROYED");
		const trackId = track.id || track.url || track.title;
		const existing = options?.fresh ? null : streamManager.getStreamByTrack(trackId);
		if (existing && !existing.destroyed) return normalizeStreamInfo(track, { stream: existing, type: "arbitrary" });

		let stream = await extensionManager.provideStream(track);
		if (isDestroyed()) {
			stream?.stream?.destroy?.();
			throw new Error("PLAYER_DESTROYED");
		}
		if (stream?.remote && stream.handle) return normalizeStreamInfo(track, stream);
		if (stream?.stream || stream?.url || stream?.recreate) return normalizeStreamInfo(track, stream);

		stream = await pluginManager.getStream(track, {
			...options,
			context: { ...options?.context, playerId },
		});
		if (isDestroyed()) {
			stream?.stream?.destroy?.();
			throw new Error("PLAYER_DESTROYED");
		}
		if (stream?.remote && stream.handle) return normalizeStreamInfo(track, stream);
		if (stream?.stream || stream?.url || stream?.recreate) {
			if (stream.stream) {
				const existingAgain = options?.fresh ? null : streamManager.getStreamByTrack(trackId);
				if (existingAgain && !existingAgain.destroyed) {
					stream.stream.destroy?.();
					return normalizeStreamInfo(track, { stream: existingAgain, type: "arbitrary" });
				}
			}
			return normalizeStreamInfo(track, stream);
		}
		if (!pluginManager.hasStreamCandidate(track, playerId)) throw new Error(`UNRECOVERABLE_NO_PLUGIN:${track.title}`);
		throw new Error(`No stream available for track: ${track.title}`);
	}
}
