import { AudioPlayerStatus } from "@discordjs/voice";
import { isBusExecError, type Bus, type ExecContext } from "../bus";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { AudioController } from "./AudioController";
import type { Track } from "../types";
import type { PlayFlowState } from "./types";

interface RecoverySlot {
	retries: number;
	watchTimer: ReturnType<typeof setTimeout> | null;
	/** Track `retries` belongs to. */
	track?: Track | null;
	/** Tracks given up in a row. */
	skips?: number;
}

/**
 * Monitors playback for stalls (`recovery.watch`) and runs bounded recovery (`recovery.run`) in lane `recovery`/`reject`.
 */
export class RecoveryController {
	private readonly slots = new Map<string, RecoverySlot>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		// covers several attempts and possibly a skip; every step keeps its own limit
		this.bus.setDefaults("recovery.run", { lane: { key: "recovery", policy: "reject" }, timeoutMs: 0 });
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
		this.bus.unregOwner("RecoveryController");
		for (const id of [...this.slots.keys()]) this.detach(id);
	}

	private register(): void {
		// only audio that is really heard ends a stall; a rebuilt stream that stays in Buffering does not count
		this.bus.on("audio.playing", (_payload, meta) => {
			const slot = meta.playerId ? this.slots.get(meta.playerId) : undefined;
			if (!slot) return;
			slot.retries = 0;
			slot.skips = 0;
		});

		this.bus.register(
			"RecoveryController",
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

		this.bus.register(
			"RecoveryController",
			"recovery.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const antiStuck = ctx.input?.player?.options?.antiStuck;
				if (antiStuck?.enabled === false) {
					this.bus.logLine("debug", "[RecoveryController] " + `recovery.watch skipped (player=${playerId}, antiStuck disabled)`);
					return;
				}
				const slot = this.ensure(playerId);
				if (slot.watchTimer) {
					clearTimeout(slot.watchTimer);
					slot.watchTimer = null;
				}
				const timeoutMs = antiStuck?.stuckTimeoutMs ?? PLAYER_DEFAULTS.antiStuck.stuckTimeoutMs;
				if (timeoutMs <= 0) {
					this.bus.logLine(
						"debug",
						"[RecoveryController] " + `recovery.watch skipped (player=${playerId}, timeoutMs=${timeoutMs})`,
					);
					return;
				}

				const audioSlot = this.audio.get(playerId);
				if (!audioSlot) return;
				if (audioSlot.activeStream?.remote || audioSlot.activeStream?.handle) {
					this.bus.logLine("debug", "[RecoveryController] " + `recovery.watch skipped (player=${playerId}, remote playback)`);
					return;
				}
				const armedSessionId = audioSlot.sessionId;

				this.bus.logLine("debug", "[RecoveryController] " + `recovery.watch armed (player=${playerId}, timeoutMs=${timeoutMs})`);
				slot.watchTimer = setTimeout(() => {
					slot.watchTimer = null;
					const cur = this.audio.get(playerId);
					if (!cur || cur.disposed || cur.sessionId !== armedSessionId) return;
					if (cur.audioPlayer.state.status === AudioPlayerStatus.Buffering) {
						this.bus.logLine(
							"warn",
							"[RecoveryController] " +
								`track stuck in Buffering after ${timeoutMs}ms (player=${playerId}, track="${cur.activeTrack?.title ?? "unknown"}")`,
						);
						this.bus.emit(playerId, "track.stuck", { track: cur.activeTrack }, "RecoveryController");
						void this.bus.try(
							"recovery.run",
							{
								playerId,
								player: ctx.input?.player,
								track: cur.activeTrack,
								position: this.audio.getPlaybackDurationMs(playerId),
								reason: "stuck",
							},
							{ playerId, source: "RecoveryController" },
						);
					}
				}, timeoutMs);
				slot.watchTimer.unref?.();
			},
			{ optional: true },
		);

		this.bus.register("RecoveryController", "recovery.run", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.ensure(playerId);
			const track = ctx.input?.track;
			if (slot.track !== track) {
				slot.track = track;
				slot.retries = 0;
			}
			const antiStuck = ctx.input?.player?.options?.antiStuck;
			const maxRetries = antiStuck?.maxRetries ?? PLAYER_DEFAULTS.antiStuck.maxRetries;
			let failure: unknown;

			while (slot.retries < maxRetries) {
				slot.retries++;
				this.bus.emit(playerId, "recovery.started", { track, attempt: slot.retries }, "RecoveryController");
				try {
					await ctx.exec("stream.reposition", {
						...ctx.input,
						playerId,
						position: ctx.input?.position ?? 0,
						reason: "stuck",
					});
					this.bus.emit(playerId, "recovery.succeeded", { track }, "RecoveryController");
					return true;
				} catch (err) {
					// skip, stop or a seek took over
					if (ctx.signal.aborted) return false;
					if (isBusExecError(err) && ["LANE_REPLACED", "ABORTED", "DISPOSED"].includes(err.code)) return false;
					failure = err;
				}
				// nothing to give up on (called without a track): one attempt is all there is
				if (!track) return false;
				const session = this.audio.get(playerId)?.sessionId;
				await new Promise((resolve) => setTimeout(resolve, antiStuck?.retryDelayMs ?? PLAYER_DEFAULTS.antiStuck.retryDelayMs));
				if (ctx.signal.aborted || this.audio.get(playerId)?.sessionId !== session) return false;
			}

			// out of retries: give the track up, unless the player has moved on by itself
			const audio = this.audio.get(playerId);
			this.bus.emit(playerId, "recovery.failed", { track, retries: slot.retries, error: failure }, "RecoveryController");
			if (!audio || !track || audio.activeTrack !== track) return false;
			this.bus.emit(playerId, "track.error", { error: failure ?? new Error("Track is stuck"), track }, "RecoveryController");
			slot.retries = 0;
			slot.skips = (slot.skips ?? 0) + 1;
			if (slot.skips >= Math.max(1, antiStuck?.controlledSkipThreshold ?? 3)) {
				slot.skips = 0;
				await ctx.exec("play.stop", { playerId, excludeLanes: ["recovery"] });
				await ctx.exec("idle.begin", { playerId });
				this.bus.emit(playerId, "queue.ended", {}, "RecoveryController");
				return false;
			}
			await ctx.exec("skip", { playerId, player: ctx.input?.player });
			return false;
		});
	}
}
