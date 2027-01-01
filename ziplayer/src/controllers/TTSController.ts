import {
	AudioPlayer,
	AudioPlayerStatus,
	createAudioPlayer,
	createAudioResource,
	NoSubscriberBehavior,
	StreamType,
} from "@discordjs/voice";
import type { Bus, ExecContext } from "../bus";
import type { StreamInfo, Track } from "../types";
import type { AudioController } from "./AudioController";
import type { ConnectionController } from "./ConnectionController";
import type { ForwardController } from "./ForwardController";

interface TTSSlot {
	ttsPlayer: AudioPlayer;
	disposed: boolean;
	wasMusicPlaying: boolean;
	interruptedSessionId: number | null;
	activeAbort: AbortController | null;
}

const DEFAULT_TTS_START_MS = 10_000;
const DEFAULT_MAX_TTS_MS = 60_000;

/**
 * Handles `tts.play` and `tts.stop` in lane `tts` (`queue` policy) using a dedicated per-player `AudioPlayer`.
 * Pauses the main `AudioPlayer` while TTS speaks, switches subscriptions to `ttsPlayer`, then restores & unpauses.
 */
export class TTSController {
	private readonly slots = new Map<string, TTSSlot>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
		private readonly connections?: ConnectionController,
		private readonly forward?: ForwardController,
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
			};
			this.slots.set(playerId, slot);
		}
		return slot;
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
			if (timeoutMs && timeoutMs > 0) {
				timer = setTimeout(() => {
					try {
						ttsSlot.ttsPlayer.stop(true);
					} catch {}
					done();
				}, timeoutMs);
				timer.unref?.();
			}
		});
	}

	private register(): void {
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
				let started = false;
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
						ctx.input?.startTimeoutMs ?? DEFAULT_TTS_START_MS,
					);
					if (!ttsSlot.disposed && !itemAc.signal.aborted && ttsSlot.ttsPlayer.state.status === AudioPlayerStatus.Playing) {
						await this.waitForStatus(ttsSlot, (s) => s === AudioPlayerStatus.Idle, itemAc.signal, DEFAULT_MAX_TTS_MS);
					}
					return !itemAc.signal.aborted;
				} finally {
					ctx.signal?.removeEventListener("abort", onParentAbort);
					if (ttsSlot.activeAbort === itemAc) ttsSlot.activeAbort = null;
					try {
						ttsSlot.ttsPlayer.stop(true);
					} catch {}
					try {
						void streamInfo?.destroy?.();
					} catch {}
					if (started && !ttsSlot.disposed) {
						this.bus.emit(playerId, "tts.ended", { track }, "TTSController");
					}
					this.restoreMainPlayer(playerId, ttsSlot);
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
			try {
				ttsSlot.ttsPlayer.stop(true);
			} catch {}
			if (!hadActive) {
				this.restoreMainPlayer(playerId, ttsSlot);
			}
		});
	}
}
