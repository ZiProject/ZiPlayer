import { BusExecError, isBusExecError, type Bus, type BusOwner, type ExecContext } from "../bus";
import type { AudioController } from "./AudioController";
import type { PlayFlowState } from "./types";

/**
 * Handles `session.validate`, `skip`, and `previous`.
 */
export class FlowController {
	private readonly b: BusOwner;

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		this.b = bus.owner("FlowController");
		this.register();
	}

	public dispose(): void {
		this.b.dispose();
	}

	private register(): void {
		this.b.reg("session.validate", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.audio.get(playerId);
			if (!slot) {
				this.b.debug(`session.validate -> false (player=${playerId}, no audio slot)`);
				return false;
			}
			if (typeof ctx.input?.sessionId === "number" && ctx.input.sessionId !== slot.sessionId) {
				this.b.debug(
					`session.validate -> false, stopping flow (player=${playerId}, stale session=${ctx.input.sessionId} != current=${slot.sessionId})`,
				);
				ctx.stop();
				return false;
			}
			this.b.debug(`session.validate -> true (player=${playerId}, session=${slot.sessionId})`);
			return true;
		});

		this.b.reg("skip", async (ctx: ExecContext<PlayFlowState & { index?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const reason = new BusExecError("LANE_REPLACED", "Aborted by skip", { execName: "skip", playerId });
			this.bus.abortLane(playerId, "play", reason);
			this.bus.abortLane(playerId, "stream", reason);
			this.bus.abortLane(playerId, "seek", reason);
			this.bus.abortLane(playerId, "related", reason);
			await ctx.exec("play.clearPause", { playerId });
			await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true });
			await ctx.exec("stream.destroy", { playerId });
			const next = await ctx.value("next.pick", { playerId, ignoreLoop: true, index: ctx.input?.index });
			if (next) {
				try {
					await ctx.exec("play.start", { ...ctx.input, playerId, track: next });
				} catch (err) {
					if (isBusExecError(err) && err.code === "LANE_REPLACED") return null;
					throw err;
				}
				return next;
			}
			await ctx.exec("idle.begin", { playerId });
			this.b.emit(playerId, "queue.ended", {});
			return null;
		});

		this.b.reg("previous", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return null;
			const prev = await ctx.value("queue.previous", { playerId });
			if (!prev) return null;
			const reason = new BusExecError("LANE_REPLACED", "Aborted by previous", { execName: "previous", playerId });
			this.bus.abortLane(playerId, "play", reason);
			this.bus.abortLane(playerId, "stream", reason);
			this.bus.abortLane(playerId, "seek", reason);
			this.bus.abortLane(playerId, "related", reason);
			await ctx.exec("play.clearPause", { playerId });
			await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true });
			await ctx.exec("stream.destroy", { playerId });
			try {
				await ctx.exec("play.start", { ...ctx.input, playerId, track: prev });
			} catch (err) {
				if (isBusExecError(err) && err.code === "LANE_REPLACED") return null;
				throw err;
			}
			return prev;
		});
	}
}
