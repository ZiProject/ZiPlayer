import { BusExecError, isBusExecError, type Bus, type ExecContext } from "../bus";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { AudioController } from "./AudioController";
import type { PlayFlowState } from "./types";

/**
 * Handles `session.validate`, `play.startOrSkip`, `skip`, and `previous`.
 */
export class FlowController {
	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
		private readonly play: { stopEpoch(playerId: string): number },
	) {
		// these span several start attempts; every attempt keeps its own limit
		for (const name of ["skip", "previous", "play.startOrSkip"]) this.bus.setDefaults(name, { timeoutMs: 0 });
		this.register();
	}

	public dispose(): void {
		this.bus.unregOwner("FlowController");
	}

	private register(): void {
		this.bus.register("FlowController", "session.validate", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.audio.get(playerId);
			if (!slot) {
				this.bus.logLine("debug", "[FlowController] " + `session.validate -> false (player=${playerId}, no audio slot)`);
				return false;
			}
			if (typeof ctx.input?.sessionId === "number" && ctx.input.sessionId !== slot.sessionId) {
				this.bus.logLine(
					"debug",
					"[FlowController] " +
						`session.validate -> false, stopping flow (player=${playerId}, stale session=${ctx.input.sessionId} != current=${slot.sessionId})`,
				);
				ctx.stop();
				return false;
			}
			this.bus.logLine("debug", "[FlowController] " + `session.validate -> true (player=${playerId}, session=${slot.sessionId})`);
			return true;
		});

		// Start `track`, retrying it (antiStuck) and then moving on through the queue. Resolves the track that started, or
		// null. With `fallback: false` (continuing playback) a track that cannot start throws instead.
		this.bus.register("FlowController", "play.startOrSkip", async (ctx: ExecContext<PlayFlowState & { fallback?: boolean }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const { fallback = true, ...input } = ctx.input;
			const antiStuck = input.player?.options?.antiStuck;
			const retries = antiStuck?.enabled === false ? 0 : (antiStuck?.maxRetries ?? PLAYER_DEFAULTS.antiStuck.maxRetries);
			const retryDelayMs = antiStuck?.retryDelayMs ?? PLAYER_DEFAULTS.antiStuck.retryDelayMs;
			const threshold = Math.max(1, antiStuck?.controlledSkipThreshold ?? PLAYER_DEFAULTS.antiStuck.controlledSkipThreshold);

			const epoch = this.play.stopEpoch(playerId);
			let track = input.track ?? null;
			for (let failures = 1; track; failures++) {
				let failure: unknown;
				for (let attempt = 0; attempt <= retries; attempt++) {
					try {
						await ctx.exec("play.start", { ...input, playerId, track });
						return track;
					} catch (error) {
						if (ctx.signal.aborted) throw error;
						if (isBusExecError(error) && ["LANE_REPLACED", "ABORTED", "DISPOSED"].includes(error.code)) throw error;
						failure = error;
					}
					if (attempt < retries) {
						const session = this.audio.get(playerId)?.sessionId;
						await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
						// stop, skip or destroy while waiting: the player belongs to them now
						if (ctx.signal.aborted || this.audio.get(playerId)?.sessionId !== session) return null;
						if (this.play.stopEpoch(ctx.playerId ?? playerId) !== epoch) return null;
					}
				}
				if (!fallback) {
					await ctx.exec("queue.clearCurrent", { playerId });
					await ctx.exec("idle.begin", { playerId });
					throw failure;
				}
				this.bus.emit(playerId, "track.error", { error: failure, track }, "FlowController");
				if (failures >= threshold) {
					await ctx.exec("queue.clearCurrent", { playerId });
					break;
				}
				track = (await ctx.value("next.pick", { playerId, ignoreLoop: true })) ?? null;
			}
			await ctx.exec("idle.begin", { playerId });
			this.bus.emit(playerId, "queue.ended", {}, "FlowController");
			return null;
		});

		this.bus.register("FlowController", "skip", async (ctx: ExecContext<PlayFlowState & { index?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const epoch = this.play.stopEpoch(playerId);
			const stopped = () => this.play.stopEpoch(ctx.playerId ?? playerId) !== epoch;
			const reason = new BusExecError("LANE_REPLACED", "Aborted by skip", { execName: "skip", playerId });
			this.bus.abortLane(playerId, "play", reason);
			this.bus.abortLane(playerId, "stream", reason);
			this.bus.abortLane(playerId, "seek", reason);
			this.bus.abortLane(playerId, "related", reason);
			await ctx.exec("play.clearPause", { playerId });
			// Fade the old track out without waiting for it; cut as before when it cannot be faded.
			const release = (await ctx.value<() => void>("stream.detach", { playerId })) ?? (() => {});
			if (!(await ctx.value<boolean>("audio.retire", { playerId, release }))) {
				release();
				await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true, keepSpeech: true });
				await ctx.exec("stream.destroy", { playerId });
			}
			const next = await ctx.value("next.pick", { playerId, ignoreLoop: true, index: ctx.input?.index });
			if (stopped()) return null;
			try {
				return await ctx.value("play.startOrSkip", { ...ctx.input, playerId, track: next ?? null });
			} catch (err) {
				if (stopped() || (isBusExecError(err) && err.code === "LANE_REPLACED")) return null;
				throw err;
			}
		});

		this.bus.register("FlowController", "previous", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const epoch = this.play.stopEpoch(playerId);
			const prev = await ctx.value("queue.previous", { playerId });
			if (this.play.stopEpoch(ctx.playerId ?? playerId) !== epoch) return null;
			if (!prev) return null;
			const reason = new BusExecError("LANE_REPLACED", "Aborted by previous", { execName: "previous", playerId });
			this.bus.abortLane(playerId, "play", reason);
			this.bus.abortLane(playerId, "stream", reason);
			this.bus.abortLane(playerId, "seek", reason);
			this.bus.abortLane(playerId, "related", reason);
			await ctx.exec("play.clearPause", { playerId });
			await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true, keepSpeech: true });
			await ctx.exec("stream.destroy", { playerId });
			try {
				return await ctx.value("play.startOrSkip", { ...ctx.input, playerId, track: prev });
			} catch (err) {
				if (isBusExecError(err) && err.code === "LANE_REPLACED") return null;
				throw err;
			}
		});
	}
}
