import type { AudioResource } from "@discordjs/voice";
import type { Bus, ExecContext } from "../bus";
import type { StreamInfo, Track } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { AudioController } from "./AudioController";
import type { PlayFlowState } from "./types";

const PCM_BYTES_PER_SECOND = 192_000; // 48 kHz * 2 channels * 2 bytes (16-bit LE)
const STEP_MS = 40;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const t = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(t);
			reject(signal?.reason);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function getBufferedMs(resource: AudioResource): number {
	const volBytes = (resource.volume as any)?.readableLength ?? 0;
	const playBytes = (resource.playStream as any)?.readableLength ?? 0;
	return ((volBytes + playBytes) / PCM_BYTES_PER_SECOND) * 1000;
}

/**
 * Handles `fade.in`, `fade.out`, and `fade.watch` (including crossfade & smartTransition duration).
 */
export class FadeController {
	private readonly watchers = new Map<string, AbortController>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		this.register();
	}

	public detach(playerId: string): void {
		const ac = this.watchers.get(playerId);
		if (ac) {
			ac.abort();
			this.watchers.delete(playerId);
		}
	}

	public rekey(oldId: string, newId: string): void {
		const ac = this.watchers.get(oldId);
		if (!ac) return;
		this.watchers.delete(oldId);
		this.watchers.set(newId, ac);
	}

	public dispose(): void {
		this.bus.unregOwner("FadeController");
		for (const ac of this.watchers.values()) ac.abort();
		this.watchers.clear();
	}

	private resolveFadeMs(state: PlayFlowState): number {
		if (typeof state.fadeMs === "number") return Math.max(0, state.fadeMs);
		const opts = state.player?.options;
		if (!opts?.crossfade?.enabled) return 0;
		const smart = opts.smartTransition;
		let duration =
			smart?.enabled ?
				(smart.baseDurationMs ?? opts.crossfade.durationMs ?? PLAYER_DEFAULTS.crossfade.durationMs)
			:	(opts.crossfade.durationMs ?? PLAYER_DEFAULTS.crossfade.durationMs);
		if (smart?.enabled && smart.genreAware && state.track?.metadata?.genre) {
			const g = String(state.track.metadata.genre).toLowerCase().trim();
			const map = smart.genreDurations;
			if (map && typeof map[g] === "number") duration = map[g];
		}
		const minMs = smart?.minDurationMs ?? PLAYER_DEFAULTS.smartTransition.minDurationMs;
		const maxMs = smart?.maxDurationMs ?? PLAYER_DEFAULTS.smartTransition.maxDurationMs;
		return Math.max(minMs, Math.min(maxMs, duration));
	}

	private async rampVolume(
		resource: AudioResource,
		stream: StreamInfo | null | undefined,
		fromGain: number,
		toGain: number,
		durationMs: number,
		playerId: string,
		track: any,
		signal?: AbortSignal,
	): Promise<void> {
		const applyGain = (vol: number) => {
			if (resource.volume) {
				resource.volume.setVolume(vol);
			} else if (stream?.setVolume) {
				Promise.resolve(stream.setVolume(vol)).catch(() => undefined);
			}
		};
		if (!resource.volume && !stream?.setVolume) return;
		if (durationMs <= 0) {
			applyGain(this.audio.computeTargetVolume(playerId, track, toGain));
			return;
		}
		const steps = Math.max(1, Math.round(durationMs / STEP_MS));
		const stepMs = durationMs / steps;
		for (let i = 1; i <= steps; i++) {
			if (signal?.aborted || resource.ended || this.audio.isRetired(resource)) return;
			const t = i / steps;
			const gain = fromGain + (toGain - fromGain) * t;
			this.audio.setEnvelope(resource, gain);
			applyGain(this.audio.computeTargetVolume(playerId, track, gain));
			await sleep(stepMs, signal).catch(() => undefined);
		}
	}

	private register(): void {
		this.bus.register(
			"FadeController",
			"fade.in",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const resource = ctx.input?.resource as AudioResource | undefined;
				const slot = playerId ? this.audio.get(playerId) : undefined;
				if (!playerId || !resource) return;
				if (slot?.mixer) return; // PcmCrossfadeMixer handles fade-in per slot
				const stream = (ctx.input?.stream as StreamInfo | undefined) ?? slot?.activeStream;
				if (!resource.volume && !stream?.setVolume) return;
				const durationMs = ctx.input?.fadeInMs ?? this.resolveFadeMs(ctx.input);
				if (durationMs <= 0) {
					this.bus.logLine("debug", "[FadeController] " + `fade.in skipped (player=${playerId}, durationMs=0)`);
					const vol = this.audio.computeTargetVolume(playerId, ctx.input?.track, 1);
					if (resource.volume) resource.volume.setVolume(vol);
					else if (stream?.setVolume) await Promise.resolve(stream.setVolume(vol)).catch(() => undefined);
					return;
				}
				this.bus.logLine("debug", "[FadeController] " + `fade.in ramping volume (player=${playerId}, durationMs=${durationMs})`);
				await this.rampVolume(resource, stream, 0, 1, durationMs, playerId, ctx.input?.track, ctx.signal);
			},
			{ optional: true },
		);

		this.bus.register(
			"FadeController",
			"fade.out",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const slot = playerId ? this.audio.get(playerId) : undefined;
				const durationMs = this.resolveFadeMs(ctx.input);
				if (!playerId) return;
				if (slot?.mixer) {
					slot.mixer.fadeOut(durationMs);
					return;
				}
				const resource = (ctx.input?.resource as AudioResource | undefined) ?? slot?.activeResource;
				const stream = (ctx.input?.stream as StreamInfo | undefined) ?? slot?.activeStream;
				if (!resource || (!resource.volume && !stream?.setVolume)) return;
				if (durationMs <= 0) {
					if (resource.volume) resource.volume.setVolume(0);
					else if (stream?.setVolume) await Promise.resolve(stream.setVolume(0)).catch(() => undefined);
					return;
				}
				await this.rampVolume(resource, stream, 1, 0, durationMs, playerId, ctx.input?.track, ctx.signal);
			},
			{ optional: true },
		);

		this.bus.register(
			"FadeController",
			"fade.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const resource = ctx.input?.resource as AudioResource | undefined;
				const track = ctx.input?.track;
				if (!playerId || !resource || !track || !track.duration) return;
				if (track.isLive || !Number.isFinite(track.duration) || track.duration <= 0) return;

				const fadeMs = this.resolveFadeMs(ctx.input);
				if (fadeMs <= 0) {
					this.bus.logLine("debug", "[FadeController] " + `fade.watch skipped (player=${playerId}, fadeMs=0)`);
					return;
				}
				this.bus.logLine(
					"debug",
					"[FadeController] " + `fade.watch armed (player=${playerId}, fadeMs=${fadeMs}, duration=${track.duration}ms)`,
				);

				this.detach(playerId);
				const ac = new AbortController();
				this.watchers.set(playerId, ac);

				const timer = setInterval(() => {
					const slot = this.audio.get(playerId);
					if (ac.signal.aborted || resource.ended || !slot || slot.disposed || !track.duration) {
						clearInterval(timer);
						this.watchers.delete(playerId);
						return;
					}
					const playedMs = this.audio.getPlaybackDurationMs(playerId);
					const remainingMs = track.duration - playedMs;
					if (slot.mixer) {
						if (remainingMs <= fadeMs) {
							clearInterval(timer);
							this.watchers.delete(playerId);
							void this.bus.try(
								"crossfade.next",
								{ playerId, player: ctx.input?.player, track, fadeMs, sessionId: slot.sessionId },
								{ playerId, source: "FadeController" },
							);
						}
						return;
					}
					const bufferedMs = getBufferedMs(resource);
					const streamEnded = Boolean((resource.playStream as any)?.readableEnded);
					if ((remainingMs <= fadeMs && bufferedMs <= fadeMs * 2) || (streamEnded && bufferedMs <= fadeMs)) {
						clearInterval(timer);
						this.watchers.delete(playerId);
						void this.bus.try("fade.out", { playerId, resource, track, fadeMs }, { source: "FadeController" });
					}
				}, 200);
				ac.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
			},
			{ optional: true },
		);

		this.bus.register(
			"FadeController",
			"crossfade.next",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.audio.get(playerId);
				if (!slot || slot.disposed || !slot.mixer) return;
				const expectedSessionId = ctx.input?.sessionId ?? slot.sessionId;
				if (slot.sessionId !== expectedSessionId) return;

				const fadeMs = ctx.input?.fadeMs ?? PLAYER_DEFAULTS.crossfade.durationMs;
				const nextTrack = await this.bus.value<Track | null>("next.peek", { playerId }, { playerId, source: "FadeController" });
				if (slot.disposed || !slot.mixer || slot.sessionId !== expectedSessionId) return;
				if (!nextTrack) {
					await this.bus.try("fade.out", { playerId, fadeMs }, { playerId, source: "FadeController" });
					return;
				}
				// Prevent slotEnd from firing track.end while the next track is still loading
				slot.suppressEnd = true;
				let stream: StreamInfo | undefined;
				try {
					stream = await this.bus.value<StreamInfo | undefined>(
						"stream.get",
						{ playerId, player: ctx.input?.player, track: nextTrack },
						{ playerId, mode: "first", timeoutMs: ctx.input?.player?.options?.extractorTimeout, source: "FadeController" },
					);
					if (slot.disposed || !slot.mixer || slot.sessionId !== expectedSessionId) {
						try {
							void stream?.destroy?.();
						} catch {}
						return;
					}
					if (!stream) {
						slot.suppressEnd = false;
						if (slot.mixerSlotId === null) {
							void this.bus.try(
								"track.end",
								{ playerId, player: ctx.input?.player, track: ctx.input?.track, sessionId: slot.sessionId, reason: "end" },
								{ playerId, source: "FadeController" },
							);
						} else {
							await this.bus.try("fade.out", { playerId, fadeMs }, { playerId, source: "FadeController" });
						}
						return;
					}
					const pickedTrack = await this.bus.value<Track | null>(
						"next.pick",
						{ playerId, player: ctx.input?.player, track: ctx.input?.track, reason: "crossfade" },
						{ playerId, source: "FadeController" },
					);
					if (!pickedTrack || slot.disposed || !slot.mixer || slot.sessionId !== expectedSessionId) {
						try {
							void stream?.destroy?.();
						} catch {}
						slot.suppressEnd = false;
						if (!pickedTrack && !slot.disposed && slot.sessionId === expectedSessionId) {
							await this.bus.try("fade.out", { playerId, fadeMs }, { playerId, source: "FadeController" });
						}
						return;
					}
					let activeTrack = pickedTrack;
					const sameTrack = pickedTrack === nextTrack || (pickedTrack.id === nextTrack.id && pickedTrack.url === nextTrack.url);
					if (!sameTrack) {
						try {
							void stream?.destroy?.();
						} catch {}
						stream = await this.bus.value<StreamInfo | undefined>(
							"stream.get",
							{ playerId, player: ctx.input?.player, track: activeTrack },
							{ playerId, mode: "first", timeoutMs: ctx.input?.player?.options?.extractorTimeout, source: "FadeController" },
						);
						if (slot.disposed || !slot.mixer || slot.sessionId !== expectedSessionId) {
							try {
								void stream?.destroy?.();
							} catch {}
							return;
						}
						if (!stream) {
							slot.suppressEnd = false;
							if (slot.mixerSlotId === null) {
								void this.bus.try(
									"track.end",
									{ playerId, player: ctx.input?.player, track: activeTrack, sessionId: slot.sessionId, reason: "end" },
									{ playerId, source: "FadeController" },
								);
							} else {
								await this.bus.try("fade.out", { playerId, fadeMs }, { playerId, source: "FadeController" });
							}
							return;
						}
					}
					await this.bus.exec("stream.commit", { playerId, stream }, { playerId, source: "FadeController" });
					const filtered = await this.bus.value<StreamInfo | undefined>(
						"stream.filter",
						{ playerId, player: ctx.input?.player, track: activeTrack, stream, crossfade: true },
						{ playerId, source: "FadeController" },
					);
					if (slot.disposed || !slot.mixer || slot.sessionId !== expectedSessionId) {
						try {
							void (filtered ?? stream)?.destroy?.();
						} catch {}
						return;
					}
					const nextState: PlayFlowState = {
						playerId,
						player: ctx.input?.player,
						track: activeTrack,
						stream: filtered ?? stream,
						crossfade: true,
						crossfadeMs: fadeMs,
					};
					await this.bus.exec("resource.create", nextState, { playerId, source: "FadeController" });
					await this.bus.exec("audio.play", nextState, { playerId, source: "FadeController" });
					void this.bus.try("fade.watch", nextState, { playerId, source: "FadeController" });
					void this.bus.try("recovery.watch", nextState, { playerId, source: "FadeController" });
				} catch (error) {
					try {
						void stream?.destroy?.();
					} catch {}
					if (!slot.disposed && slot.sessionId === expectedSessionId) {
						slot.suppressEnd = false;
						this.bus.emit(playerId, "track.error", { error, track: nextTrack }, "FadeController");
						if (slot.mixerSlotId === null) {
							void this.bus.try(
								"track.end",
								{ playerId, player: ctx.input?.player, track: nextTrack, sessionId: slot.sessionId, reason: "end" },
								{ playerId, source: "FadeController" },
							);
						}
					}
				}
			},
			{ optional: true },
		);
	}
}
