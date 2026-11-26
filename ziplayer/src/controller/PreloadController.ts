import type { AudioResource } from "@discordjs/voice";
import {
	type Track,
	type TrackLoadResult,
	type PromotedPreload,
	type StreamInfo,
	type StreamSlot,
	normalizeStreamInfo,
} from "../types";
import type { Bus } from "../structures/Bus";
import { playerDataMap } from "../structures/PlayerDataRegistry";
import { createPlayerRequestId } from "../structures/Bus";
import type { TrackLoader } from "../structures/TrackLoader";
import type { PreloadManager } from "../structures/PreloadManager";
import type { PreloadControllerOptions } from "../types";
import { toError } from "../utils/errors";
import { queryPlaybackSession } from "../structures/PlaybackSession";
import type { DebugLogger } from "../types";
import {
	BUS_EVENT,
	BUS_OUTPUT,
	BUS_REQUEST,
	CONTROLLER_RPC,
	PLAYER_QUERY,
	PLAYER_RPC,
	traceBusSignal,
} from "../structures/BusContract";

export interface PreloadState {
	preload?: PromotedPreload | null;
	generation?: number;
	abortController?: AbortController | null;
}

/**
 * Owns preload lifecycle for every player.
 *
 * Shared, singleton — created once in PlayerManager constructor. Attachment is tracked
 * in each player's `data` Map (registered by `attach(playerId)`, released by `detach(playerId)`); the
 * actual preload slot lives in the (also shared) `PreloadManager` this controller was
 * constructed with. Every `preload.*` RPC/query below, plus the
 * `BUS_REQUEST.preloadRequest` ("[Player]->[Preload]:request" in `traceBusSignal` terms) input,
 * is registered exactly once, in the constructor,
 * and routes by `ctx.playerId` / `event.playerId`.
 */
export class PreloadController {
	private readonly bus?: Bus;
	private readonly loader: TrackLoader;
	private readonly manager: PreloadManager;
	private get states(): Map<string, PreloadState> {
		return playerDataMap(this.bus!, "controller.preload.states");
	}
	private readonly debug?: DebugLogger;

	public constructor(bus: Bus, options: PreloadControllerOptions) {
		this.bus = bus;
		this.loader = options.loader;
		this.manager = options.manager;
		this.debug = options.debug;

		if (bus) {
			bus.handle<{ track: Track }, AudioResource | null>("PreloadController", CONTROLLER_RPC.playbackPromotePreload, ({ track }, ctx) =>
				this.promotePreload(ctx.playerId, track),
			);
			bus.handle<void, void>("PreloadController", PLAYER_RPC.preloadNext, (_req, ctx) => this.preload(ctx.playerId));
			bus.handle<void, void>("PreloadController", PLAYER_RPC.preloadCancel, (_req, ctx) => this.cancel(ctx.playerId));
			bus.handle<void, void>("PreloadController", PLAYER_RPC.preloadCancelSafe, (_req, ctx) => this.cancelSafely(ctx.playerId));
			bus.handle<void, void>("PreloadController", PLAYER_RPC.preloadClear, (_req, ctx) => this.clear(ctx.playerId));
			bus.handle<{ track: Track }, boolean>("PreloadController", PLAYER_RPC.preloadHas, ({ track }, ctx) => this.has(ctx.playerId, track));
			bus.handle<{ track: Track }, PromotedPreload | null>("PreloadController", PLAYER_RPC.preloadPromote, ({ track }, ctx) =>
				this.takePreloaded(ctx.playerId, track),
			);
			bus.handle("PreloadController", PLAYER_RPC.preloadState, (_req, ctx) => this.getState(ctx.playerId));
			bus.onInput(BUS_REQUEST.preloadRequest, (event) => {
				if (!this.states.has(event.playerId)) return;
				this.debug?.(
					`[PreloadController] ${traceBusSignal(BUS_REQUEST.preloadRequest)} guild=${event.playerId} track=${event.track.title}`,
				);
				void this.handleRequest(event.playerId, event);
			});
		}
	}

	// ---------------------------------------------------------------------
	// Per-player lifecycle
	// ---------------------------------------------------------------------

	/** Marks `playerId` as attached; the preload slot itself lives in `PreloadManager`. */
	public attach(playerId: string): void {
		if (this.states.has(playerId)) return;
		this.states.set(playerId, {
			preload: null,
			generation: 0,
			abortController: new AbortController(),
		});
	}

	/** Releases `playerId`: stops routing input events to it and cancels any in-flight preload. */
	public detach(playerId: string): void {
		const state = this.states.get(playerId);
		if (!state) return;
		state.abortController?.abort();
		this.states.delete(playerId);
		this.loader.cancelPreload(playerId);
	}

	/** Global shutdown: releases every player. */
	public dispose(): void {
		for (const playerId of [...this.states.keys()]) this.detach(playerId);
	}

	public has(playerId: string, track: Track): boolean {
		return this.loader.hasPreload(playerId, track);
	}
	public aggregateSnapshot(): { active: number } {
		let active = 0;
		for (const state of this.states.values()) {
			if (state.preload || state.generation) active++;
		}
		return { active };
	}

	// ---------------------------------------------------------------------
	// Preload operations (all keyed by playerId)
	// ---------------------------------------------------------------------

	public promotePreload(playerId: string, track: Track): AudioResource | null {
		const bus = this.bus;
		if (!bus) return null;
		const session = queryPlaybackSession(bus, playerId);
		if (!session) return null;
		const promoted = bus.dispatchSync<{ track: Track }, PromotedPreload | null>(playerId, PLAYER_RPC.preloadPromote, { track });
		if (!promoted) return null;
		const streamInfo: StreamInfo =
			promoted.streamInfo ?
				normalizeStreamInfo(promoted.track, promoted.streamInfo)
			:	normalizeStreamInfo(promoted.track, { stream: promoted.stream as any, type: "arbitrary" });
		const resource = bus.dispatchSync<
			{ stream: import("stream").Readable; track: Track; inputType?: import("@discordjs/voice").StreamType },
			AudioResource
		>(playerId, PLAYER_RPC.resourceCreate, {
			stream: (streamInfo.stream ?? promoted.stream) as import("stream").Readable,
			track: promoted.track,
			inputType: streamInfo.inputType,
		});
		session.setResource(resource);
		void bus
			.dispatch(playerId, CONTROLLER_RPC.playbackPlay, { resource, session }, { signal: session.signal })
			.then(() => {
				if (!session.isActive()) return;
				session.markPlaying(0);
				bus.event(playerId, { type: BUS_EVENT.playbackStateChanged, session: session.snapshot() });
			})
			.catch((error) => {
				if (!session.isActive()) return;
				const normalized = toError(error);
				bus.event(playerId, { type: BUS_EVENT.trackError, session: session.snapshot(), error: normalized });
			});
		return resource;
	}

	public getState(playerId: string): { hasSlot: boolean; currentSlot: StreamSlot } {
		const currentSlot = this.manager.slotState(playerId);
		return {
			hasSlot: Boolean(currentSlot.track || currentSlot.streamInfo || currentSlot.streamId || currentSlot.isLoading),
			currentSlot,
		};
	}

	public async preload(playerId: string): Promise<void> {
		await this.loader.preloadNext(playerId);
		if (this.bus) this.bus.publish(playerId, BUS_EVENT.preloadStateChanged, { requestedTrack: null, valid: false });
	}

	/**
	 * Compatibility hook for PlaybackOrchestrator's preload fast-path.
	 * Promotion remains owned by TrackLoader.loadWithRecovery(), which already
	 * consumes a valid preload before resolving a fresh stream. Returning null
	 * here avoids consuming the slot before a PlaybackSession exists.
	 */
	public peek(_playerId: string, _track: Track): TrackLoadResult | null {
		return null;
	}

	/** Bus input entry point; keeps preload ownership inside this controller. */
	private async handleRequest(
		playerId: string,
		event: { type: typeof BUS_REQUEST.preloadRequest; requestId: string; track: Track },
	): Promise<void> {
		if (this.loader.hasPreload(playerId, event.track)) {
			this.debug?.(
				`[PreloadController] ${traceBusSignal(BUS_OUTPUT.preloadReady)} guild=${playerId} track=${event.track.title} (already loaded)`,
			);
			if (this.bus)
				this.bus.emitOutput({ type: BUS_OUTPUT.preloadReady, requestId: event.requestId, playerId, track: event.track });
			return;
		}

		this.debug?.(`[PreloadController] ${traceBusSignal(BUS_OUTPUT.preloadLoading)} guild=${playerId} track=${event.track.title}`);
		if (this.bus)
			this.bus.emitOutput({ type: BUS_OUTPUT.preloadLoading, requestId: event.requestId, playerId, track: event.track });
		try {
			const preloaded = await this.loader.preloadNext(playerId);
			if (!preloaded || !this.loader.hasPreload(playerId, event.track)) {
				this.debug?.(`[PreloadController] No preload available for ${event.track.title}; playback will resolve it on demand`);
				if (this.bus)
					this.bus.emitOutput({ type: BUS_OUTPUT.preloadReady, requestId: event.requestId, playerId, track: event.track });
				return;
			}
			this.debug?.(`[PreloadController] ${traceBusSignal(BUS_OUTPUT.preloadReady)} guild=${playerId} track=${event.track.title}`);
			if (this.bus)
				this.bus.emitOutput({ type: BUS_OUTPUT.preloadReady, requestId: event.requestId, playerId, track: event.track });
		} catch (error) {
			this.debug?.(
				`[PreloadController] ${traceBusSignal(BUS_OUTPUT.preloadFailed)} guild=${playerId} track=${event.track.title}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
			if (this.bus) {
				this.bus.emitOutput({
					type: BUS_OUTPUT.preloadFailed,
					requestId: event.requestId,
					playerId,
					track: event.track,
					error: toError(error),
				});
			}
		}
	}

	public request(playerId: string, track: Track): Promise<Track> {
		if (!this.bus) return Promise.resolve(track);
		this.debug?.(`[PreloadController] ${traceBusSignal(BUS_REQUEST.preloadRequest)} guild=${playerId} track=${track.title}`);
		return this.bus
			.request(playerId, { type: BUS_REQUEST.preloadRequest, requestId: createPlayerRequestId(), track })
			.then((event) => event.track);
	}

	public takePreloaded(playerId: string, track: Track): PromotedPreload | null {
		const promoted = this.manager.takePreloaded(playerId, track);
		if (promoted && this.bus) this.bus.publish(playerId, BUS_EVENT.preloadPromoted, track);
		return promoted;
	}
	public cancel(playerId: string): void {
		this.loader.cancelPreload(playerId);
		if (this.bus) this.bus.publish(playerId, BUS_EVENT.preloadCancelled);
	}
	public async cancelSafely(playerId: string): Promise<void> {
		await this.loader.cancelPreloadSafely(playerId);
		if (this.bus) this.bus.publish(playerId, BUS_EVENT.preloadCancelled);
	}
	public clear(playerId: string): void {
		this.manager.clearPreloadSlot(playerId);
	}
}
