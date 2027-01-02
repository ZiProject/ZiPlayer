import type { Bus, ExecContext } from "../bus";
import type { PlayerOptions, VoiceChannel } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { PlayFlowState } from "./types";

interface PresenceSlot {
	playerId: string;
	leaveOnEnd: boolean;
	leaveOnEmpty: boolean;
	pauseOnEmpty: boolean;
	pausedByEmpty: boolean;
	leaveTimeout: number;
	endTimer: ReturnType<typeof setTimeout> | null;
	emptyTimer: ReturnType<typeof setTimeout> | null;
	channelId: string | null;
	unlistenVoice: (() => void) | null;
}

/**
 * Manages voice channel presence watching (`leaveOnEmpty`, `pauseOnEmpty`) and idle leave timers (`leaveOnEnd`).
 */
export class PresenceController {
	private readonly slots = new Map<string, PresenceSlot>();

	public constructor(private readonly bus: Bus) {
		this.register();
	}

	public attach(
		playerId: string,
		options: Pick<PlayerOptions, "leaveOnEnd" | "leaveOnEmpty" | "pauseOnEmpty" | "leaveTimeout"> = {},
	): PresenceSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = {
				playerId,
				leaveOnEnd: options.leaveOnEnd ?? PLAYER_DEFAULTS.leaveOnEnd,
				leaveOnEmpty: options.leaveOnEmpty ?? PLAYER_DEFAULTS.leaveOnEmpty,
				pauseOnEmpty: options.pauseOnEmpty ?? PLAYER_DEFAULTS.pauseOnEmpty,
				pausedByEmpty: false,
				leaveTimeout: options.leaveTimeout ?? PLAYER_DEFAULTS.leaveTimeout,
				endTimer: null,
				emptyTimer: null,
				channelId: null,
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

	public rekey(oldId: string, newId: string): void {
		const slot = this.slots.get(oldId);
		if (!slot) return;
		slot.playerId = newId;
		this.slots.delete(oldId);
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.bus.unregOwner("PresenceController");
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
		this.bus.on("player.created", (payload: any, meta) => {
			if (meta.playerId) this.attach(meta.playerId, payload?.options);
		});

		const clearPausedByEmpty = (_payload: unknown, meta: { playerId?: string }) => {
			const slot = meta.playerId ? this.slots.get(meta.playerId) : undefined;
			if (slot) slot.pausedByEmpty = false;
		};
		this.bus.on("player.resumed", clearPausedByEmpty);
		this.bus.on("player.stopped", clearPausedByEmpty);
		this.bus.on("track.started", clearPausedByEmpty);

		this.bus.register(
			"PresenceController",
			"presence.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.attach(playerId);
				const channel = ctx.input?.channel as VoiceChannel | undefined;
				const client = channel?.guild?.client;
				if (!channel || !client || typeof client.on !== "function") return;

				if (slot.channelId !== null && slot.channelId !== channel.id) {
					if (slot.emptyTimer) {
						clearTimeout(slot.emptyTimer);
						slot.emptyTimer = null;
					}
					slot.pausedByEmpty = false;
				}
				slot.channelId = channel.id;

				if (slot.unlistenVoice) {
					slot.unlistenVoice();
					slot.unlistenVoice = null;
				}

				const onVoiceStateUpdate = (oldState: any, newState: any) => {
					if (oldState?.channelId === newState?.channelId) return;
					const ch =
						oldState?.channelId === channel.id ? oldState.channel
						: newState?.channelId === channel.id ? newState.channel
						: null;
					if (!ch) return;
					const currentId = slot.playerId;
					const nonBotCount = this.countNonBotMembers(ch);
					if (nonBotCount === 0) {
						if (slot.pauseOnEmpty && !slot.pausedByEmpty) {
							void this.bus
								.value<boolean>("play.pause", { playerId: currentId }, { playerId: currentId, source: "PresenceController" })
								.then((paused) => {
									if (paused) slot.pausedByEmpty = true;
								})
								.catch(() => {});
						}
						if (slot.leaveOnEmpty && !slot.emptyTimer) {
							slot.emptyTimer = setTimeout(
								() => {
									slot.emptyTimer = null;
									void this.bus.try(
										"conn.destroy",
										{ playerId: slot.playerId, kind: "discord" },
										{ source: "PresenceController" },
									);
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
						if (slot.pauseOnEmpty && slot.pausedByEmpty) {
							slot.pausedByEmpty = false;
							void this.bus.try("play.resume", { playerId: currentId }, { playerId: currentId, source: "PresenceController" });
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

		this.bus.register("PresenceController", "idle.begin", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.attach(playerId);
			if (slot.endTimer) {
				clearTimeout(slot.endTimer);
				slot.endTimer = null;
			}
			if (!slot.leaveOnEnd) {
				this.bus.logLine("debug", "[PresenceController] " + `idle.begin skipped (player=${playerId}, leaveOnEnd=false)`);
				return;
			}
			const delay = Math.max(0, slot.leaveTimeout);
			if (delay === 0) {
				this.bus.logLine(
					"debug",
					"[PresenceController] " + `idle.begin destroying immediately (player=${playerId}, leaveTimeout=0)`,
				);
				void this.bus.try("conn.destroy", { playerId, kind: "discord" }, { source: "PresenceController" });
				return;
			}
			this.bus.logLine("debug", "[PresenceController] " + `idle.begin armed leave timer (player=${playerId}, delayMs=${delay})`);
			slot.endTimer = setTimeout(() => {
				slot.endTimer = null;
				void this.bus.try("conn.destroy", { playerId, kind: "discord" }, { source: "PresenceController" });
			}, delay);
			slot.endTimer.unref?.();
		});

		this.bus.register("PresenceController", "idle.cancel", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (slot?.endTimer) {
				clearTimeout(slot.endTimer);
				slot.endTimer = null;
				this.bus.logLine("debug", "[PresenceController] " + `idle.cancel cleared endTimer (player=${playerId})`);
			}
		});
	}
}
