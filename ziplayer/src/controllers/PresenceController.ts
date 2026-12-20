import type { Bus, BusOwner, ExecContext } from "../bus";
import type { PlayerOptions, VoiceChannel } from "../types";
import type { PlayFlowState } from "./types";

interface PresenceSlot {
	leaveOnEnd: boolean;
	leaveOnEmpty: boolean;
	pauseOnEmpty: boolean;
	leaveTimeout: number;
	endTimer: ReturnType<typeof setTimeout> | null;
	emptyTimer: ReturnType<typeof setTimeout> | null;
	unlistenVoice: (() => void) | null;
}

/**
 * Manages voice channel presence watching (`leaveOnEmpty`, `pauseOnEmpty`) and idle leave timers (`leaveOnEnd`).
 */
export class PresenceController {
	private readonly b: BusOwner;
	private readonly slots = new Map<string, PresenceSlot>();

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("PresenceController");
		this.register();
	}

	public attach(
		playerId: string,
		options: Pick<PlayerOptions, "leaveOnEnd" | "leaveOnEmpty" | "pauseOnEmpty" | "leaveTimeout"> = {},
	): PresenceSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = {
				leaveOnEnd: options.leaveOnEnd ?? true,
				leaveOnEmpty: options.leaveOnEmpty ?? true,
				pauseOnEmpty: options.pauseOnEmpty ?? false,
				leaveTimeout: options.leaveTimeout ?? 30_000,
				endTimer: null,
				emptyTimer: null,
				unlistenVoice: null,
			};
			this.slots.set(playerId, slot);
		} else {
			if (options.leaveOnEnd !== undefined) slot.leaveOnEnd = options.leaveOnEnd;
			if (options.leaveOnEmpty !== undefined) slot.leaveOnEmpty = options.leaveOnEmpty;
			if (options.pauseOnEmpty !== undefined) slot.pauseOnEmpty = options.pauseOnEmpty;
			if (options.leaveTimeout !== undefined) slot.leaveTimeout = options.leaveTimeout;
		}
		return slot;
	}

	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		this.clearTimers(slot);
		if (slot.unlistenVoice) {
			slot.unlistenVoice();
			slot.unlistenVoice = null;
		}
		this.slots.delete(playerId);
	}

	public dispose(): void {
		this.b.dispose();
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private clearTimers(slot: PresenceSlot): void {
		if (slot.endTimer) {
			clearTimeout(slot.endTimer);
			slot.endTimer = null;
		}
		if (slot.emptyTimer) {
			clearTimeout(slot.emptyTimer);
			slot.emptyTimer = null;
		}
	}

	private countNonBotMembers(channel: any): number {
		const members = channel?.members;
		if (!members) return 1;
		if (typeof members.filter === "function") {
			return members.filter((m: any) => !m?.user?.bot).size ?? 0;
		}
		return 1;
	}

	private register(): void {
		this.b.reg(
			"presence.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.attach(playerId);
				const channel = ctx.input?.channel as VoiceChannel | undefined;
				const client = channel?.guild?.client;
				if (!channel || !client || typeof client.on !== "function") return;

				if (slot.unlistenVoice) {
					slot.unlistenVoice();
					slot.unlistenVoice = null;
				}

				const onVoiceStateUpdate = (oldState: any, newState: any) => {
					const ch =
						oldState?.channelId === channel.id ? oldState.channel
						: newState?.channelId === channel.id ? newState.channel
						: null;
					if (!ch) return;
					const nonBotCount = this.countNonBotMembers(ch);
					if (nonBotCount === 0) {
						if (slot.pauseOnEmpty) {
							void this.b.try("play.pause", { playerId });
						}
						if (slot.leaveOnEmpty && !slot.emptyTimer) {
							slot.emptyTimer = setTimeout(
								() => {
									slot.emptyTimer = null;
									void this.b.try("conn.destroy", { playerId, kind: "discord" });
								},
								Math.max(0, slot.leaveTimeout),
							);
							slot.emptyTimer.unref?.();
						}
					} else {
						if (slot.emptyTimer) {
							clearTimeout(slot.emptyTimer);
							slot.emptyTimer = null;
						}
						if (slot.pauseOnEmpty) {
							void this.b.try("play.resume", { playerId });
						}
					}
				};

				client.on("voiceStateUpdate", onVoiceStateUpdate);
				slot.unlistenVoice = () => {
					client.off?.("voiceStateUpdate", onVoiceStateUpdate);
					client.removeListener?.("voiceStateUpdate", onVoiceStateUpdate);
				};
			},
			{ optional: true },
		);

		this.b.reg("idle.begin", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.attach(playerId);
			if (slot.endTimer) {
				clearTimeout(slot.endTimer);
				slot.endTimer = null;
			}
			if (!slot.leaveOnEnd) {
				this.b.debug(`idle.begin skipped (player=${playerId}, leaveOnEnd=false)`);
				return;
			}
			const delay = Math.max(0, slot.leaveTimeout);
			if (delay === 0) {
				this.b.debug(`idle.begin destroying immediately (player=${playerId}, leaveTimeout=0)`);
				void this.b.try("conn.destroy", { playerId, kind: "discord" });
				return;
			}
			this.b.debug(`idle.begin armed leave timer (player=${playerId}, delayMs=${delay})`);
			slot.endTimer = setTimeout(() => {
				slot.endTimer = null;
				void this.b.try("conn.destroy", { playerId, kind: "discord" });
			}, delay);
			slot.endTimer.unref?.();
		});

		this.b.reg("idle.cancel", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (slot) {
				const had = Boolean(slot.endTimer || slot.emptyTimer);
				this.clearTimers(slot);
				if (had) this.b.debug(`idle.cancel cleared timers (player=${playerId})`);
			}
		});
	}
}
