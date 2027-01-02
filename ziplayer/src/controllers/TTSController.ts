import {
	AudioPlayer,
	AudioPlayerStatus,
	createAudioPlayer,
	createAudioResource,
	NoSubscriberBehavior,
	StreamType,
} from "@discordjs/voice";
import type { PcmCrossfadeMixer } from "../audio/PcmCrossfadeMixer";
import type { Bus, ExecContext } from "../bus";
import type { PlayerOptions, StreamInfo, Track } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { AudioController } from "./AudioController";
import type { ConnectionController } from "./ConnectionController";
import type { ForwardController } from "./ForwardController";
import type { StreamController } from "./StreamController";

interface TTSSlot {
	ttsPlayer: AudioPlayer;
	disposed: boolean;
	wasMusicPlaying: boolean;
	interruptedSessionId: number | null;
	activeAbort: AbortController | null;
	activeMixerId: string | null;
	isDucking: boolean;
	seq: number;
	options?: PlayerOptions["tts"];
}

/** `fadeMs`, with the earlier `FadeMs` spelling still accepted. */
const resolveFadeMs = (options?: PlayerOptions["tts"]): number => {
	const value = options?.fadeMs ?? options?.FadeMs;
	return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : PLAYER_DEFAULTS.tts.fadeMs;
};

/**
 * Handles `tts.play` and `tts.stop` in lane `tts` (`queue` policy).
 * In `"pause"` mode (default), pauses the main `AudioPlayer` and switches subscriptions to `ttsPlayer`.
 * In `"priority"` mode, ducks the music slot in `PcmCrossfadeMixer` and mixes TTS PCM on top of it.
 */
export class TTSController {
	private readonly slots = new Map<string, TTSSlot>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
		private readonly connections?: ConnectionController,
		private readonly forward?: ForwardController,
		private readonly stream?: StreamController,
	) {
		this.bus.setDefaults("tts.play", { lane: { key: "tts", policy: "queue" }, timeoutMs: 0 });
		this.register();
	}

	private ensure(playerId: string): TTSSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			const ttsPlayer = createAudioPlayer({
				behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
			});
			ttsPlayer.on("error", (error) => {
				this.bus.logLine(
					"warn",
					"[TTSController] " + `ttsPlayer error (player=${playerId}): ${error instanceof Error ? error.message : String(error)}`,
				);
				try {
					ttsPlayer.stop(true);
				} catch {}
			});
			slot = {
				ttsPlayer,
				disposed: false,
				wasMusicPlaying: false,
				interruptedSessionId: null,
				activeAbort: null,
				activeMixerId: null,
				isDucking: false,
				seq: 0,
			};
			this.slots.set(playerId, slot);
		}
		return slot;
	}

	private getTtsOptions(playerId: string): PlayerOptions["tts"] | undefined {
		return this.audio.playerResolver?.(playerId)?.options?.tts ?? this.slots.get(playerId)?.options;
	}

	public getTtsPlayer(playerId: string): AudioPlayer | undefined {
		return this.slots.get(playerId)?.ttsPlayer;
	}

	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		slot.disposed = true;
		slot.activeAbort?.abort();
		slot.activeAbort = null;
		if (slot.activeMixerId) {
			try {
				this.audio.get(playerId)?.mixer?.removeSlot(slot.activeMixerId);
			} catch {}
			slot.activeMixerId = null;
		}
		if (slot.isDucking) {
			slot.isDucking = false;
			this.audio.setDuckFactor(playerId, 1, 0);
		}
		try {
			slot.ttsPlayer.stop(true);
		} catch {}
		this.slots.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const slot = this.slots.get(oldId);
		if (!slot) return;
		this.slots.delete(oldId);
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.bus.unregOwner("TTSController");
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private subscribeTarget(playerId: string, target: AudioPlayer): void {
		const connSlot = this.connections?.get(playerId);
		if (!connSlot) return;
		connSlot.speechPlayer = target === this.slots.get(playerId)?.ttsPlayer ? target : null;
		if (connSlot.discord) {
			connSlot.discordSub = connSlot.discord.subscribe(target) ?? null;
		}
		for (const wa of connSlot.webAudio.values()) {
			try {
				wa.subscribe(target);
			} catch {}
		}
	}

	private restoreMainPlayer(playerId: string, ttsSlot: TTSSlot): void {
		if (ttsSlot.disposed) return;
		const audioSlot = this.audio.get(playerId);
		const wasPlaying = ttsSlot.wasMusicPlaying;
		const recordedSession = ttsSlot.interruptedSessionId;
		ttsSlot.wasMusicPlaying = false;
		ttsSlot.interruptedSessionId = null;

		const leaderId = this.forward?.getLeaderId(playerId) ?? null;
		const leaderPlayer = leaderId ? this.audio.getAudioPlayer(leaderId) : undefined;
		if (leaderPlayer) {
			this.subscribeTarget(playerId, leaderPlayer);
			return;
		}

		if (!audioSlot || audioSlot.disposed) return;
		this.subscribeTarget(playerId, audioSlot.audioPlayer);

		if (
			wasPlaying &&
			audioSlot.audioPlayer.state.status === AudioPlayerStatus.Paused &&
			(recordedSession === null || audioSlot.sessionId === recordedSession)
		) {
			audioSlot.audioPlayer.unpause();
		}
	}

	private waitForStatus(
		ttsSlot: TTSSlot,
		accepts: (status: AudioPlayerStatus) => boolean,
		signal?: AbortSignal,
		timeoutMs?: number,
		keepAliveWhilePlaying = false,
	): Promise<void> {
		if (ttsSlot.disposed || signal?.aborted) return Promise.resolve();
		if (accepts(ttsSlot.ttsPlayer.state.status)) return Promise.resolve();

		return new Promise<void>((resolve) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | null = null;
			const done = () => {
				if (settled) return;
				settled = true;
				if (timer) clearTimeout(timer);
				ttsSlot.ttsPlayer.off("stateChange", onState);
				ttsSlot.ttsPlayer.off("error", done);
				signal?.removeEventListener("abort", done);
				resolve();
			};
			const onState = (_oldState: any, newState: any) => {
				if (accepts(newState.status) || ttsSlot.disposed) done();
			};
			ttsSlot.ttsPlayer.on("stateChange", onState);
			ttsSlot.ttsPlayer.on("error", done);
			signal?.addEventListener("abort", done, { once: true });
			const scheduleTimeout = () => {
				if (!timeoutMs || timeoutMs <= 0) return;
				timer = setTimeout(() => {
					if (keepAliveWhilePlaying && ttsSlot.ttsPlayer.state.status === AudioPlayerStatus.Playing) {
						scheduleTimeout();
						return;
					}
					try {
						ttsSlot.ttsPlayer.stop(true);
					} catch {}
					done();
				}, timeoutMs);
				timer.unref?.();
			};
			scheduleTimeout();
		});
	}

	private waitForMixerSlotEnd(mixer: PcmCrossfadeMixer, slotId: string, signal?: AbortSignal, timeoutMs?: number): Promise<void> {
		if (mixer.destroyed || signal?.aborted || !mixer.activeSlots().includes(slotId)) {
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | null = null;
			let lastPos = mixer.positionMs(slotId) ?? 0;
			const done = () => {
				if (settled) return;
				settled = true;
				if (timer) clearTimeout(timer);
				mixer.off("slotEnd", onSlotEnd);
				mixer.off("close", done);
				signal?.removeEventListener("abort", done);
				resolve();
			};
			const onSlotEnd = (ev: { id: string }) => {
				if (ev.id === slotId || mixer.destroyed) done();
			};
			mixer.on("slotEnd", onSlotEnd);
			mixer.once("close", done);
			signal?.addEventListener("abort", done, { once: true });
			const scheduleTimeout = () => {
				if (!timeoutMs || timeoutMs <= 0) return;
				timer = setTimeout(() => {
					const curPos = mixer.positionMs(slotId);
					if (curPos !== null && curPos > lastPos) {
						lastPos = curPos;
						scheduleTimeout();
						return;
					}
					try {
						mixer.removeSlot(slotId);
					} catch {}
					done();
				}, timeoutMs);
				timer.unref?.();
			};
			scheduleTimeout();
		});
	}

	private register(): void {
		this.bus.on("player.created", (payload: any, meta) => {
			if (!meta.playerId || !payload?.options?.tts) return;
			this.ensure(meta.playerId).options = payload.options.tts;
		});

		// Queue speech and return at once: `play()` must not wait for it. `stop()` reaches it through the `tts` lane,
		// `destroy()` through `abortPlayer`.
		this.bus.register("TTSController", "tts.enqueue", (ctx: ExecContext<any>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			void this.bus.try("tts.play", ctx.input, { playerId, source: "TTSController" }).then((result) => {
				if (!result.ok && !/abort/i.test(result.error.message)) {
					this.bus.logLine("warn", `[TTSController] queued speech failed: ${result.error.message}`);
				}
			});
			return true;
		});

		this.bus.register(
			"TTSController",
			"tts.play",
			async (
				ctx: ExecContext<{ playerId?: string; text?: string; track?: Track; stream?: StreamInfo; startTimeoutMs?: number }>,
			) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return false;
				const audioSlot = this.audio.get(playerId);
				if (!audioSlot || audioSlot.disposed) return false;

				const ttsSlot = this.ensure(playerId);
				if (ttsSlot.disposed) return false;

				const ttsOpts = this.getTtsOptions(playerId);
				const mode = ttsOpts?.mode ?? PLAYER_DEFAULTS.tts.mode;
				const bgVolume =
					typeof ttsOpts?.backgroundVolume === "number" && Number.isFinite(ttsOpts.backgroundVolume) ?
						Math.max(0, Math.min(100, ttsOpts.backgroundVolume))
					:	PLAYER_DEFAULTS.tts.backgroundVolume;
				const fadeMs = resolveFadeMs(ttsOpts);
				const ttsGain =
					typeof ttsOpts?.volume === "number" && Number.isFinite(ttsOpts.volume) ?
						Math.max(0, Math.min(200, ttsOpts.volume)) / 100
					:	1;
				const maxTtsMs =
					typeof ttsOpts?.maxTimeTts === "number" && Number.isFinite(ttsOpts.maxTimeTts) && ttsOpts.maxTimeTts > 0 ?
						ttsOpts.maxTimeTts
					:	PLAYER_DEFAULTS.tts.maxTimeTts;

				const track: Track = ctx.input.track ?? {
					id: `tts:${Date.now()}`,
					title: ctx.input.text ?? "TTS",
					url: `tts://${encodeURIComponent(ctx.input.text ?? "")}`,
					duration: 0,
					requestedBy: "tts",
					source: "tts",
				};

				const itemAc = new AbortController();
				ttsSlot.activeAbort = itemAc;
				const onParentAbort = () => itemAc.abort(ctx.signal?.reason);
				if (ctx.signal?.aborted) onParentAbort();
				else ctx.signal?.addEventListener("abort", onParentAbort, { once: true });

				let streamInfo = ctx.input.stream;
				let pcmStreamInfo: StreamInfo | undefined;
				let started = false;
				let usedMixer = false;
				try {
					if (!streamInfo) {
						const res = await ctx.try<StreamInfo>(
							"stream.get",
							{ playerId, track, usePreload: false },
							{ mode: "first", signal: itemAc.signal },
						);
						if (res.ok) streamInfo = res.value;
					}
					if (!streamInfo?.stream || itemAc.signal.aborted || ttsSlot.disposed) return false;

					const canPriorityMix =
						mode === "priority" &&
						!this.forward?.getLeaderId(playerId) &&
						Boolean(audioSlot.mixer && !audioSlot.mixer.destroyed && audioSlot.mixerSlotId) &&
						audioSlot.audioPlayer.state.status === AudioPlayerStatus.Playing &&
						!audioSlot.activeStream?.remote &&
						!audioSlot.activeStream?.handle &&
						(streamInfo.streamType === StreamType.Raw || Boolean(this.stream));

					if (canPriorityMix && audioSlot.mixer) {
						pcmStreamInfo =
							streamInfo.streamType === StreamType.Raw ?
								streamInfo
							:	await this.stream!.toPcm(playerId, streamInfo, itemAc.signal);
						if (
							!pcmStreamInfo?.stream ||
							itemAc.signal.aborted ||
							ttsSlot.disposed ||
							audioSlot.disposed ||
							!audioSlot.mixer ||
							audioSlot.mixer.destroyed
						) {
							return false;
						}

						usedMixer = true;
						if (!ttsSlot.isDucking) {
							ttsSlot.isDucking = true;
							this.audio.setDuckFactor(playerId, bgVolume / 100, fadeMs);
						}

						const ttsMixerId = `tts:${Date.now()}:${++ttsSlot.seq}`;
						ttsSlot.activeMixerId = ttsMixerId;
						started = true;
						this.bus.emit(playerId, "tts.started", { text: ctx.input.text, track }, "TTSController");
						audioSlot.mixer.play(pcmStreamInfo.stream, {
							id: ttsMixerId,
							fadeInMs: Math.min(fadeMs, 100),
							gain: ttsGain,
						});
						await this.waitForMixerSlotEnd(audioSlot.mixer, ttsMixerId, itemAc.signal, maxTtsMs);
						return !itemAc.signal.aborted;
					}

					if (ttsSlot.interruptedSessionId === null) {
						ttsSlot.wasMusicPlaying = audioSlot.audioPlayer.state.status === AudioPlayerStatus.Playing;
						ttsSlot.interruptedSessionId = audioSlot.sessionId;
					}

					if (ttsSlot.wasMusicPlaying && audioSlot.audioPlayer.state.status === AudioPlayerStatus.Playing) {
						audioSlot.audioPlayer.pause(true);
					}
					this.subscribeTarget(playerId, ttsSlot.ttsPlayer);

					const resource = createAudioResource(streamInfo.stream, {
						inputType: streamInfo.streamType ?? StreamType.Arbitrary,
						metadata: track,
						inlineVolume: true,
					});
					resource.volume?.setVolume(this.audio.computeTargetVolume(playerId, track));

					started = true;
					this.bus.emit(playerId, "tts.started", { text: ctx.input.text, track }, "TTSController");
					ttsSlot.ttsPlayer.play(resource);

					await this.waitForStatus(
						ttsSlot,
						(s) => s === AudioPlayerStatus.Playing || s === AudioPlayerStatus.Idle,
						itemAc.signal,
						ctx.input?.startTimeoutMs ?? PLAYER_DEFAULTS.tts.startTimeoutMs,
					);
					if (!ttsSlot.disposed && !itemAc.signal.aborted && ttsSlot.ttsPlayer.state.status === AudioPlayerStatus.Playing) {
						await this.waitForStatus(ttsSlot, (s) => s === AudioPlayerStatus.Idle, itemAc.signal, maxTtsMs, true);
					}
					return !itemAc.signal.aborted;
				} finally {
					ctx.signal?.removeEventListener("abort", onParentAbort);
					if (ttsSlot.activeAbort === itemAc) ttsSlot.activeAbort = null;
					if (ttsSlot.activeMixerId) {
						try {
							audioSlot.mixer?.removeSlot(ttsSlot.activeMixerId);
						} catch {}
						ttsSlot.activeMixerId = null;
					}
					if (!usedMixer) {
						try {
							ttsSlot.ttsPlayer.stop(true);
						} catch {}
					}
					try {
						if (pcmStreamInfo && pcmStreamInfo !== streamInfo) void pcmStreamInfo.destroy?.();
						void streamInfo?.destroy?.();
					} catch {}
					if (started && !ttsSlot.disposed) {
						this.bus.emit(playerId, "tts.ended", { track }, "TTSController");
					}
					if (usedMixer) {
						if (ttsSlot.isDucking && !ttsSlot.disposed) {
							ttsSlot.isDucking = false;
							this.audio.setDuckFactor(playerId, 1, fadeMs);
						}
					} else {
						this.restoreMainPlayer(playerId, ttsSlot);
					}
				}
			},
		);

		this.bus.register("TTSController", "tts.stop", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const ttsSlot = this.slots.get(playerId);
			if (!ttsSlot || ttsSlot.disposed) return;
			const hadActive = Boolean(ttsSlot.activeAbort);
			ttsSlot.activeAbort?.abort();
			if (ttsSlot.activeMixerId) {
				try {
					this.audio.get(playerId)?.mixer?.removeSlot(ttsSlot.activeMixerId);
				} catch {}
				ttsSlot.activeMixerId = null;
			}
			try {
				ttsSlot.ttsPlayer.stop(true);
			} catch {}
			if (!hadActive) {
				if (ttsSlot.isDucking) {
					ttsSlot.isDucking = false;
					const fadeMs = resolveFadeMs(this.getTtsOptions(playerId));
					this.audio.setDuckFactor(playerId, 1, fadeMs);
				}
				this.restoreMainPlayer(playerId, ttsSlot);
			}
		});
	}
}
