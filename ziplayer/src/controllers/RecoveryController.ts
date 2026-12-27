import { AudioPlayerStatus } from "@discordjs/voice";
import type { Bus, BusOwner, ExecContext } from "../bus";
import type { AudioController } from "./AudioController";
import type { PlayFlowState } from "./types";

interface RecoverySlot {
	retries: number;
	watchTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Monitors playback for stalls (`recovery.watch`) and runs bounded recovery (`recovery.run`) in lane `recovery`/`reject`.
 */
export class RecoveryController {
	private readonly b: BusOwner;
	private readonly slots = new Map<string, RecoverySlot>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		this.b = bus.owner("RecoveryController");
		this.bus.setDefaults("recovery.run", { lane: { key: "recovery", policy: "reject" } });
		this.register();
	}

	private ensure(playerId: string): RecoverySlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = { retries: 0, watchTimer: null };
			this.slots.set(playerId, slot);
		}
		return slot;
	}

	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (slot?.watchTimer) clearTimeout(slot.watchTimer);
		this.slots.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const slot = this.slots.get(oldId);
		if (!slot) return;
		this.slots.delete(oldId);
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.b.dispose();
		for (const id of [...this.slots.keys()]) this.detach(id);
	}

	private register(): void {
		this.b.reg(
			"recovery.disarm",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.slots.get(playerId);
				if (slot?.watchTimer) {
					clearTimeout(slot.watchTimer);
					slot.watchTimer = null;
				}
			},
			{ optional: true },
		);

		this.b.reg(
			"recovery.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const antiStuck = ctx.input?.player?.options?.antiStuck;
				if (antiStuck?.enabled === false) {
					this.b.debug(`recovery.watch skipped (player=${playerId}, antiStuck disabled)`);
					return;
				}
				const slot = this.ensure(playerId);
				if (slot.watchTimer) {
					clearTimeout(slot.watchTimer);
					slot.watchTimer = null;
				}
				const timeoutMs = antiStuck?.stuckTimeoutMs ?? 15_000;
				if (timeoutMs <= 0) {
					this.b.debug(`recovery.watch skipped (player=${playerId}, timeoutMs=${timeoutMs})`);
					return;
				}

				const audioSlot = this.audio.get(playerId);
				if (!audioSlot) return;
				if (audioSlot.activeStream?.remote || audioSlot.activeStream?.handle) {
					this.b.debug(`recovery.watch skipped (player=${playerId}, remote playback)`);
					return;
				}
				const armedSessionId = audioSlot.sessionId;

				this.b.debug(`recovery.watch armed (player=${playerId}, timeoutMs=${timeoutMs})`);
				slot.watchTimer = setTimeout(() => {
					slot.watchTimer = null;
					const cur = this.audio.get(playerId);
					if (!cur || cur.disposed || cur.sessionId !== armedSessionId) return;
					if (cur.audioPlayer.state.status === AudioPlayerStatus.Buffering) {
						this.b.warn(
							`track stuck in Buffering after ${timeoutMs}ms (player=${playerId}, track="${cur.activeTrack?.title ?? "unknown"}")`,
						);
						this.b.emit(playerId, "track.stuck", { track: cur.activeTrack });
						void this.b.try(
							"recovery.run",
							{
								playerId,
								player: ctx.input?.player,
								track: cur.activeTrack,
								position: this.audio.getPlaybackDurationMs(playerId),
								reason: "stuck",
							},
							{ playerId },
						);
					}
				}, timeoutMs);
				slot.watchTimer.unref?.();
			},
			{ optional: true },
		);

		this.b.reg("recovery.run", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.ensure(playerId);
			const maxRetries = ctx.input?.player?.options?.antiStuck?.maxRetries ?? 2;
			if (slot.retries >= maxRetries) {
				this.b.emit(playerId, "recovery.failed", { track: ctx.input?.track, retries: slot.retries });
				return false;
			}
			slot.retries++;
			this.b.emit(playerId, "recovery.started", { track: ctx.input?.track, attempt: slot.retries });
			try {
				await ctx.exec("stream.reposition", {
					...ctx.input,
					playerId,
					position: ctx.input?.position ?? 0,
					reason: "stuck",
				});
				slot.retries = 0;
				this.b.emit(playerId, "recovery.succeeded", { track: ctx.input?.track });
				return true;
			} catch (err) {
				this.b.emit(playerId, "recovery.failed", { track: ctx.input?.track, error: err });
				return false;
			}
		});
	}
}
