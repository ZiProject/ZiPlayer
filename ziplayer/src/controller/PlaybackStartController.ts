import type { AudioResource } from "@discordjs/voice";
import type { Bus } from "../structures/Bus";
import { readPlayerNamespace } from "../structures/PlayerDataRegistry";
import { PlaybackSession } from "../structures/PlaybackSession";
import type { PlaybackSessionController } from "./PlaybackSessionController";
import { CONTROLLER_RPC, PLAYER_ACTION, BUS_EVENT, PLAYER_QUERY, PLAYER_RPC } from "../structures/BusContract";
import { PlaybackMode, type PlayerMessageContext, type StreamInfo, type Track, type TrackLoadResult } from "../types";
import type { PlaybackStartControllerOptions } from "../types";
import { reportStreamError } from "./reportStreamError";
import { toError } from "../utils/errors";

/**
 * Owns loading and starting one playback session through the Bus.
 *
 * Per-player controller instance held by the shared `PlaybackOrchestrator` state for
 * `playerId`. Registers no RPC of its own: `playback.start` is registered once in the
 * orchestrator and routed by `ctx.playerId`.
 */
export class PlaybackStartController {
	private readonly bus: Bus;
	private readonly playerId: string;
	private readonly sessionController: PlaybackSessionController;
	private readonly transitionEnabled: PlaybackStartControllerOptions["transitionEnabled"];
	private readonly stopPlayback: PlaybackStartControllerOptions["stopPlayback"];
	private readonly prepareTrack: PlaybackStartControllerOptions["prepareTrack"];
	private readonly adapters: PlaybackStartControllerOptions["adapters"];
	private consecutiveFailures = 0;

	constructor(playerId: string, options: PlaybackStartControllerOptions) {
		this.playerId = playerId;
		this.bus = options.bus;
		this.sessionController = options.sessionController;
		this.transitionEnabled = options.transitionEnabled;
		this.stopPlayback = options.stopPlayback;
		this.prepareTrack = options.prepareTrack;
		this.adapters = options.adapters;
	}

	public dispose(): void {
		// No module-level registration to release; kept for a uniform per-player lifecycle API.
	}

	public async startResource(resource: AudioResource, track: Track, parentContext: PlayerMessageContext): Promise<boolean> {
		if (parentContext.signal.aborted) return false;
		await this.stopPlayback(parentContext.signal, true);

		this.bus.dispatchSync(this.playerId, CONTROLLER_RPC.trackResetRecovery, {});

		const session = this.sessionController.replace(this.playerId, track, { destroyPrevious: true });
		const context = this.childContext(parentContext, session.sessionId, session.signal);
		await this.setCurrentThroughBus(track, context);
		this.bus.event(this.playerId, { type: BUS_EVENT.trackLoading, session: session.snapshot() });

		try {
			if (context.signal.aborted || !this.isCurrentSession(session, context)) return false;
			this.bus.event(this.playerId, { type: BUS_EVENT.trackLoaded, session: session.snapshot() });

			const fwd = readPlayerNamespace<{ mode: PlaybackMode }>(this.bus, this.playerId, "controller.forward.states");
			if (fwd?.mode === PlaybackMode.REMOTE && this.bus.hasHandler(PLAYER_RPC.playbackExitRemote)) {
				await this.bus.dispatch(this.playerId, PLAYER_RPC.playbackExitRemote, undefined);
			}

			session.setResource(resource);
			await this.bus.dispatch(
				this.playerId,
				CONTROLLER_RPC.playbackPlay,
				{ resource, session, from: null, to: track },
				{ signal: context.signal },
			);
			if (context.signal.aborted || !this.isCurrentSession(session, context)) return false;
			session.markPlaying(0);
			this.consecutiveFailures = 0;
			this.bus.event(this.playerId, { type: BUS_EVENT.trackStarted, session: session.snapshot(), track });
			return true;
		} catch (error) {
			const normalized = toError(error);
			if (!context.signal.aborted && this.isCurrentSession(session, context)) {
				this.bus.event(this.playerId, {
					type: BUS_EVENT.trackError,
					session: session.snapshot(),
					error: normalized,
				});
			}
			throw error;
		}
	}

	public async start(track: Track, parentContext: PlayerMessageContext, from: Track | null = null): Promise<void> {
		if (parentContext.signal.aborted) return;
		const hasPreload =
			this.bus.hasHandler(CONTROLLER_RPC.preloadHas) ?
				this.bus.dispatchSync<{ track: Track }, boolean>(this.playerId, CONTROLLER_RPC.preloadHas, { track })
			:	(this.adapters?.hasPreload?.(track) ?? false);
		const transition = this.transitionEnabled();
		if (!transition) await this.stopPlayback(parentContext.signal, !hasPreload);

		this.bus.dispatchSync(this.playerId, CONTROLLER_RPC.trackResetRecovery, {});

		const session = this.sessionController.replace(this.playerId, track, { destroyPrevious: !transition });
		const context = this.childContext(parentContext, session.sessionId, session.signal);
		await this.setCurrentThroughBus(track, context);
		this.bus.event(this.playerId, { type: BUS_EVENT.trackLoading, session: session.snapshot() });

		try {
			const loaded = await this.bus.dispatch<{ track: Track; session: PlaybackSession }, TrackLoadResult>(
				this.playerId,
				CONTROLLER_RPC.trackLoadWithRecovery,
				{ track, session },
				{ signal: context.signal },
			);
			if (!loaded) throw new Error("Track loader is unavailable");
			if (context.signal.aborted || !this.isCurrentSession(session, context)) return;
			this.bus.event(this.playerId, { type: BUS_EVENT.trackLoaded, session: session.snapshot() });
			if (loaded.stream.remote && loaded.stream.handle?.play) {
				session.setResource(null);
				await this.bus.dispatch(this.playerId, CONTROLLER_RPC.playbackRemoteAttach, { stream: loaded.stream });
				session.markPlaying(0);
				this.consecutiveFailures = 0;
				if (transition) this.sessionController.retirePendingPrevious(this.playerId);
				this.bus.event(this.playerId, { type: BUS_EVENT.trackStarted, session: session.snapshot(), track });
				await this.prepareTrack(session, context);
				return;
			}

			const fwd = readPlayerNamespace<{ mode: PlaybackMode }>(this.bus, this.playerId, "controller.forward.states");
			if (fwd?.mode === PlaybackMode.REMOTE && this.bus.hasHandler(PLAYER_RPC.playbackExitRemote)) {
				await this.bus.dispatch(this.playerId, PLAYER_RPC.playbackExitRemote, undefined);
			}

			const filterEngine = readPlayerNamespace<{
				getFilterString?: () => string;
				lastFilteredStreamValue?: StreamInfo | null;
				clearLastFilteredStream?: () => void;
			}>(this.bus, this.playerId, "controller.filter.engines");
			const filterString = filterEngine?.getFilterString?.() ?? "";
			let activeStream = loaded.stream;
			if (filterString) {
				const filtered = await this.filterStreamThroughBus(loaded.stream, 0, context);
				if (!filtered?.stream) throw new Error("Filter controller produced no stream");
				activeStream = filtered;
			}
			const active = await this.bus.dispatch<
				{ streamInfo: StreamInfo; session: PlaybackSession },
				import("../types").ActiveStream
			>(this.playerId, CONTROLLER_RPC.streamReplace, { streamInfo: activeStream, session });
			if (context.signal.aborted || !this.isCurrentSession(session, context)) return;
			const resource = await this.bus.dispatch<
				{ stream: import("stream").Readable; track: Track; inputType?: import("@discordjs/voice").StreamType },
				AudioResource
			>(
				this.playerId,
				CONTROLLER_RPC.resourceCreate,
				{
					stream: active.stream,
					track,
					inputType: active.inputType ?? activeStream.inputType,
				},
				{ signal: context.signal },
			);
			if (context.signal.aborted || !this.isCurrentSession(session, context)) {
				return;
			}
			session.setResource(resource);
			await this.bus.dispatch(
				this.playerId,
				CONTROLLER_RPC.playbackPlay,
				{ resource, session, from, to: track },
				{ signal: context.signal },
			);
			if (context.signal.aborted || !this.isCurrentSession(session, context)) return;
			session.markPlaying(0);
			this.consecutiveFailures = 0;
			if (transition) this.sessionController.retirePendingPrevious(this.playerId);
			this.bus.event(this.playerId, { type: BUS_EVENT.trackStarted, session: session.snapshot(), track });
			await this.prepareTrack(session, context);
		} catch (error) {
			if (transition) this.sessionController.retirePendingPrevious(this.playerId);
			const normalized = toError(error);
			if (context.signal.aborted) throw error;
			if (!context.signal.aborted && this.isCurrentSession(session, context)) {
				this.bus.event(this.playerId, {
					type: BUS_EVENT.trackError,
					session: session.snapshot(),
					error: normalized,
				});
			}
			this.consecutiveFailures++;
			const controlledSkipThreshold = 3;
			if (this.consecutiveFailures >= controlledSkipThreshold) {
				this.consecutiveFailures = 0;
				this.bus.event(this.playerId, { type: BUS_EVENT.queueEnd });
				if (this.bus.hasHandler(PLAYER_RPC.lifecycleScheduleLeave)) {
					void this.bus
						.dispatch(this.playerId, PLAYER_RPC.lifecycleScheduleLeave, {})
						.catch((reportError) => reportStreamError(this.bus, this.playerId, track, reportError));
				}
			} else if (!parentContext.signal.aborted) {
				void this.bus
					.action(
						this.playerId,
						{ type: PLAYER_ACTION.skip, ignoreLoop: true, requestId: parentContext.requestId },
						parentContext,
					)
					.catch((reportError) => reportStreamError(this.bus, this.playerId, track, reportError));
			}
			throw error;
		}
	}

	private isCurrentSession(session: PlaybackSession, context: PlayerMessageContext): boolean {
		return this.sessionController.current(this.playerId) === session && session.ownsContext(context.sessionId);
	}

	private childContext(context: PlayerMessageContext, sessionId: string, sessionSignal: AbortSignal): PlayerMessageContext {
		return {
			playerId: context.playerId,
			requestId: context.requestId,
			sessionId,
			source: context.source,
			signal: AbortSignal.any([context.signal, sessionSignal]),
			timestamp: context.timestamp,
			priority: context.priority,
		};
	}

	private async setCurrentThroughBus(track: Track | null, context: PlayerMessageContext): Promise<void> {
		if (!context.signal.aborted)
			await this.bus.action(this.playerId, { type: PLAYER_ACTION.queueSetCurrent, track, requestId: context.requestId }, context);
	}

	private async filterStreamThroughBus(
		streamInfo: StreamInfo,
		position: number,
		context: PlayerMessageContext,
	): Promise<StreamInfo | null> {
		if (context.signal.aborted) return null;
		await this.bus.action(
			this.playerId,
			{ type: PLAYER_ACTION.filterSetSourceType, streamType: streamInfo.type ?? "arbitrary", requestId: context.requestId },
			context,
		);
		await this.bus.action(
			this.playerId,
			{ type: PLAYER_ACTION.filterApplyAndSeek, streamInfo, position, requestId: context.requestId },
			context,
		);
		const filterEngine = readPlayerNamespace<{
			lastFilteredStreamValue?: StreamInfo | null;
			clearLastFilteredStream?: () => void;
		}>(this.bus, this.playerId, "controller.filter.engines");
		const stream = filterEngine?.lastFilteredStreamValue ?? null;
		filterEngine?.clearLastFilteredStream?.();
		return stream;
	}
}
