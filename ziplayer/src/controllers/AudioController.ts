import {
	AudioPlayer,
	AudioPlayerStatus,
	AudioResource,
	createAudioPlayer,
	createAudioResource,
	NoSubscriberBehavior,
	StreamType,
} from "@discordjs/voice";
import { Writable } from "node:stream";
import prism from "prism-media";
import { PcmCrossfadeMixer, easeVolume } from "../audio/PcmCrossfadeMixer";
import { BusExecError, type Bus, type ExecContext, isBusExecError } from "../bus";
import type { PlayerOptions, StreamInfo, Track } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { PlayFlowState } from "./types";

// Node 26's stream pipeline fast-path can call `_write` directly on `prism-media` `FFmpeg`
// Duplex instances, which only copy `write`/`end` from `process.stdin`.
const ffmpegProto = (prism as any)?.FFmpeg?.prototype;
if (ffmpegProto && ffmpegProto._write === Writable.prototype._write) {
	ffmpegProto._write = function (this: any, chunk: any, encoding: BufferEncoding, cb: (err?: Error | null) => void) {
		if (!this.process || !this._writer || this._writer.destroyed) {
			cb();
			return;
		}
		this._writer._write(chunk, encoding, cb);
	};
}

interface AudioSlot {
	playerId: string;
	audioPlayer: AudioPlayer;
	activeResource: AudioResource | null;
	activeTrack: Track | null;
	activeStream: StreamInfo | null;
	loadingTrack: Track | null;
	pendingSeekMs: number | null;
	mixer: PcmCrossfadeMixer | null;
	mixerResource: AudioResource | null;
	mixerSlotId: string | null;
	duckFactor: number;
	volume: number;
	loudness?: PlayerOptions["loudnessNormalization"];
	sessionId: number;
	/** Where in the track the current resource starts (seek / filter / recovery reposition); `playbackDuration` restarts at 0. */
	startOffsetMs: number;
	suppressEnd: boolean;
	disposed: boolean;
	/** Ramp lengths for live volume changes and for `skip`; `0` switches the ramp off. */
	fade: { volumeMs: number; skipMs: number };
	/** Volume (percent) currently applied while a volume ramp is running. */
	rampingVolume?: number;
	/** Set by `skip`: the next resource starts silent and fades in over this many ms. */
	fadeInNext?: number;
	volumeTimer?: ReturnType<typeof setInterval>;
	/** A skipped track that is still fading out. */
	retiring?: { timer: ReturnType<typeof setTimeout>; ramp?: ReturnType<typeof setInterval>; release: () => void };
}

const RAMP_STEP_MS = 20;
const SPEECH_POLL_MS = 100;

/** Mixer slots owned by `TTSController`: a track change must leave them playing. */
const isSpeechSlot = (id: string): boolean => id.startsWith("tts:");
const hasSpeech = (slot: { mixer: PcmCrossfadeMixer | null }): boolean =>
	Boolean(
		slot.mixer &&
		!slot.mixer.destroyed &&
		typeof slot.mixer.activeSlots === "function" &&
		slot.mixer.activeSlots().some(isSpeechSlot),
	);

/** Call `step(t)` with `t` going from 0 to 1 over `durationMs`. */
function runRamp(durationMs: number, step: (t: number) => void): ReturnType<typeof setInterval> {
	const startedAt = Date.now();
	const timer = setInterval(() => {
		const t = Math.min(1, (Date.now() - startedAt) / durationMs);
		if (t >= 1) clearInterval(timer);
		step(t);
	}, RAMP_STEP_MS);
	timer.unref?.();
	return timer;
}

/**
 * Discard any pre-encrypted Opus packet buffered on subscribed Discord VoiceConnections
 * when the AudioPlayer stops abruptly or swaps resources, so stale audio from the
 * previous resource is not dispatched on the next cycle.
 */
function clearPreparedPackets(audioPlayer: AudioPlayer): void {
	const subscribers = (audioPlayer as unknown as { subscribers?: Array<{ connection?: any }> }).subscribers;
	if (!Array.isArray(subscribers)) return;
	try {
		for (const sub of subscribers) {
			const netState = sub?.connection?.state?.networking?.state;
			if (netState && netState.preparedPacket !== undefined) {
				netState.preparedPacket = undefined;
			}
		}
	} catch {}
}

/**
 * Owns `AudioPlayer`, `AudioResource` creation, volume/loudness application, and passive `AudioPlayer` idle -> `track.end`.
 */
export class AudioController {
	private readonly slots = new Map<string, AudioSlot>();
	/** Set by the manager: resolves the `PlayerHandle` a natural `track.end` needs (filters, crossfade, timeouts). */
	public playerResolver?: (playerId: string) => PlayFlowState["player"];

	public constructor(private readonly bus: Bus) {
		this.register();
	}

	public ensure(playerId: string, opts: { volume?: number; loudness?: PlayerOptions["loudnessNormalization"] } = {}): AudioSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			const audioPlayer = createAudioPlayer({
				behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
			});
			slot = {
				playerId,
				audioPlayer,
				activeResource: null,
				activeTrack: null,
				activeStream: null,
				loadingTrack: null,
				pendingSeekMs: null,
				mixer: null,
				mixerResource: null,
				mixerSlotId: null,
				duckFactor: 1,
				volume: this.clampVolume(opts.volume ?? PLAYER_DEFAULTS.volume),
				loudness: opts.loudness,
				sessionId: 0,
				startOffsetMs: 0,
				suppressEnd: false,
				disposed: false,
				fade: { volumeMs: PLAYER_DEFAULTS.fade.volumeMs, skipMs: PLAYER_DEFAULTS.fade.skipMs },
			};
			this.slots.set(playerId, slot);
			this.attachListeners(slot);
		} else {
			if (opts.volume !== undefined) slot.volume = this.clampVolume(opts.volume);
			if (opts.loudness !== undefined) slot.loudness = opts.loudness;
		}
		return slot;
	}

	/** Fade level (0..1) of each resource, so a volume ramp and a fade never overwrite each other. */
	private readonly envelopes = new WeakMap<AudioResource, number>();
	private readonly retired = new WeakSet<AudioResource>();

	public configureFade(playerId: string, fade?: { volumeMs?: number; skipMs?: number }): void {
		const slot = this.ensure(playerId);
		const pick = (value: number | undefined, fallback: number) =>
			typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback;
		slot.fade = {
			volumeMs: pick(fade?.volumeMs, PLAYER_DEFAULTS.fade.volumeMs),
			skipMs: pick(fade?.skipMs, PLAYER_DEFAULTS.fade.skipMs),
		};
	}

	public setEnvelope(resource: AudioResource, gain: number): void {
		this.envelopes.set(resource, gain);
	}

	/** True once `skip` started fading this resource out: other ramps must leave it alone. */
	public isRetired(resource: AudioResource): boolean {
		return this.retired.has(resource);
	}

	public get(playerId: string): AudioSlot | undefined {
		return this.slots.get(playerId);
	}

	public getAudioPlayer(playerId: string): AudioPlayer | undefined {
		return this.slots.get(playerId)?.audioPlayer;
	}

	/** Apply a temporary ducking multiplier (0..1) to the active music slot in `PcmCrossfadeMixer`. */
	public setDuckFactor(playerId: string, factor: number, fadeMs = 300): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		const clamped = Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 1;
		slot.duckFactor = clamped;
		if (slot.mixer && !slot.mixer.destroyed && slot.mixerSlotId) {
			const targetGain = this.computeLoudnessFactor(playerId, slot.activeTrack) * clamped;
			slot.mixer.setSlotGain(slot.mixerSlotId, targetGain, fadeMs);
		}
	}

	public computeLoudnessFactor(playerId: string, track?: Track | null): number {
		const slot = this.slots.get(playerId);
		const loudness = slot?.loudness;
		if (loudness?.enabled && track) {
			const measuredLUFS = Number(track.metadata?.lufs);
			if (Number.isFinite(measuredLUFS)) {
				const target = loudness.targetLUFS ?? PLAYER_DEFAULTS.loudnessNormalization.targetLUFS;
				const maxBoost = loudness.maxBoostDb ?? PLAYER_DEFAULTS.loudnessNormalization.maxBoostDb;
				const maxCut = loudness.maxCutDb ?? PLAYER_DEFAULTS.loudnessNormalization.maxCutDb;
				const correctionDb = Math.min(maxBoost, Math.max(-maxCut, target - measuredLUFS));
				return Math.pow(10, correctionDb / 20);
			}
		}
		return 1;
	}

	public computeTargetVolume(playerId: string, track?: Track | null, gain = 1): number {
		const slot = this.slots.get(playerId);
		const base = (slot?.rampingVolume ?? slot?.volume ?? 100) / 100;
		const factor = this.computeLoudnessFactor(playerId, track);
		return Math.max(0, base * factor * Math.max(0, Math.min(1, gain)));
	}

	public getPlaybackDurationMs(playerId: string): number {
		const slot = this.slots.get(playerId);
		if (!slot) return 0;
		if (slot.activeStream?.handle?.getPosition) {
			return Math.max(0, Number(slot.activeStream.handle.getPosition()) || 0);
		}
		let played = slot.activeResource?.playbackDuration ?? 0;
		if (slot.mixer && slot.mixerSlotId) {
			const pos = slot.mixer.positionMs(slot.mixerSlotId);
			if (pos !== null) played = pos;
		}
		return slot.startOffsetMs + played;
	}

	public setVolume(playerId: string, volume: number): boolean {
		if (!Number.isFinite(volume) || volume < 0 || volume > 200) return false;
		const slot = this.ensure(playerId);
		const oldVolume = slot.volume;
		slot.volume = Math.round(volume);
		if (slot.activeStream?.handle?.setVolume) {
			void Promise.resolve(slot.activeStream.handle.setVolume(slot.volume)).catch(() => {});
		} else if (slot.mixer) {
			slot.mixer.setMasterGain(slot.volume / 100, slot.fade.volumeMs);
		} else {
			this.rampToVolume(slot, slot.rampingVolume ?? oldVolume);
		}
		if (slot.volume !== oldVolume) {
			this.bus.emit(playerId, "volume.changed", { oldVolume, newVolume: slot.volume }, "AudioController");
		}
		return true;
	}

	/** Move the active resource from `from` percent to `slot.volume`, replacing any ramp still running. */
	private rampToVolume(slot: AudioSlot, from: number): void {
		if (slot.volumeTimer) clearInterval(slot.volumeTimer);
		slot.volumeTimer = undefined;
		slot.rampingVolume = undefined;
		const apply = () => {
			const resource = slot.activeResource;
			if (!resource?.volume) return;
			const target = this.computeTargetVolume(slot.playerId, slot.activeTrack);
			resource.volume.setVolume(target * (this.envelopes.get(resource) ?? 1));
		};
		const to = slot.volume;
		const audible = slot.audioPlayer.state.status === AudioPlayerStatus.Playing;
		if (!audible || slot.fade.volumeMs <= 0 || from === to || !slot.activeResource?.volume) return apply();
		slot.rampingVolume = from;
		slot.volumeTimer = runRamp(slot.fade.volumeMs, (t) => {
			slot.rampingVolume = t >= 1 ? undefined : from + (to - from) * easeVolume(t);
			apply();
		});
	}

	/**
	 * Fade the current track out in the background and return at once, so the next one can be fetched meanwhile.
	 * `audio.play` overwrites it whenever it is ready. Returns `false` when there is nothing that can be faded.
	 */
	private retire(slot: AudioSlot, release: () => void): boolean {
		if (slot.retiring) {
			// skipped again while still fading: keep the running fade
			slot.sessionId++;
			slot.loadingTrack = null;
			release();
			return true;
		}
		const ms = slot.fade.skipMs;
		const resource = slot.activeResource;
		const mixer = slot.mixer;
		if (ms <= 0 || !resource || (!mixer && !resource.volume) || slot.activeStream?.handle) return false;
		if (slot.audioPlayer.state.status !== AudioPlayerStatus.Playing) return false;

		this.retired.add(resource);
		slot.suppressEnd = true;
		slot.sessionId++;
		slot.loadingTrack = null;
		slot.pendingSeekMs = null;
		slot.fadeInNext = ms;

		let ramp: ReturnType<typeof setInterval> | undefined;
		if (mixer) {
			slot.mixerSlotId = null;
			mixer.fadeOut(ms, isSpeechSlot);
		} else {
			const from = resource.volume!.volume;
			ramp = runRamp(ms, (t) => resource.volume?.setVolume(from * (1 - t)));
		}
		slot.activeTrack = null;
		slot.activeResource = null;
		slot.activeStream = null;

		// nothing replaced it in time: stop for real. A later `audio.play` or `audio.stop` clears this timer.
		slot.retiring = { timer: this.armStop(slot, ms + RAMP_STEP_MS), ramp, release };
		return true;
	}

	/** Stop the player after `delayMs`, but never while speech is still being mixed in. */
	private armStop(slot: AudioSlot, delayMs: number): ReturnType<typeof setTimeout> {
		const timer = setTimeout(() => {
			const retiring = slot.retiring;
			if (!retiring) return;
			if (hasSpeech(slot)) {
				retiring.release(); // the old track is silent by now
				retiring.release = () => {};
				retiring.timer = this.armStop(slot, SPEECH_POLL_MS);
				return;
			}
			this.endRetire(slot);
			if (slot.mixer) this.destroyMixer(slot);
			slot.audioPlayer.stop(true);
		}, delayMs);
		return timer;
	}

	private endRetire(slot: AudioSlot): void {
		const retiring = slot.retiring;
		if (!retiring) return;
		slot.retiring = undefined;
		clearTimeout(retiring.timer);
		if (retiring.ramp) clearInterval(retiring.ramp);
		retiring.release();
	}

	private destroyMixer(slot: AudioSlot): void {
		const mixer = slot.mixer;
		slot.mixer = null;
		slot.mixerResource = null;
		slot.mixerSlotId = null;
		if (mixer) {
			try {
				if (!mixer.destroyed) {
					mixer.once("close", () => mixer.removeAllListeners());
					mixer.destroy();
				} else {
					mixer.removeAllListeners();
				}
			} catch {}
		}
	}

	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		slot.disposed = true;
		slot.suppressEnd = true;
		this.endRetire(slot);
		if (slot.volumeTimer) clearInterval(slot.volumeTimer);
		if (slot.activeStream?.handle?.destroy) {
			void Promise.resolve(slot.activeStream.handle.destroy()).catch(() => {});
		}
		this.destroyMixer(slot);
		try {
			slot.audioPlayer.stop(true);
		} catch {}
		slot.activeResource = null;
		slot.activeTrack = null;
		slot.activeStream = null;
		slot.loadingTrack = null;
		slot.pendingSeekMs = null;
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
		this.bus.unregOwner("AudioController");
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private clampVolume(v: number): number {
		if (!Number.isFinite(v)) return 100;
		return Math.max(0, Math.min(200, Math.round(v)));
	}

	private checkEarlyEnd(playerId: string, track: Track | null, playedMs: number): void {
		if (!track || !track.duration || track.isLive) return;
		if (!Number.isFinite(track.duration) || track.duration <= 5000) return;
		if (playedMs > 0 && playedMs < track.duration - 3000) {
			this.bus.emit(
				playerId,
				"track.endedEarly",
				{
					track,
					playedMs,
					durationMs: track.duration,
				},
				"AudioController",
			);
		}
	}

	private ensureMixer(slot: AudioSlot): PcmCrossfadeMixer {
		if (slot.mixer && !slot.mixer.destroyed) return slot.mixer;
		const mixer = new PcmCrossfadeMixer({ masterGain: slot.volume / 100 });
		mixer.setHoldOpen(true);
		mixer.on("slotEnd", (ev: { id: string; reason: string; playedMs: number; error?: Error }) => {
			if (slot.disposed) return;
			if (ev.id !== slot.mixerSlotId) return;
			const playerId = slot.playerId;
			const finishedTrack = slot.activeTrack;
			const sessionId = slot.sessionId;
			slot.mixerSlotId = null;
			if (ev.reason === "error" && ev.error) {
				this.bus.emit(playerId, "track.error", { error: ev.error, track: finishedTrack }, "AudioController");
			}
			if (ev.reason === "removed" || slot.suppressEnd) {
				slot.suppressEnd = false;
				return;
			}
			slot.activeTrack = null;
			slot.activeStream = null;
			this.checkEarlyEnd(playerId, finishedTrack, ev.playedMs);
			this.bus.emit(playerId, "audio.idle", { track: finishedTrack }, "AudioController");
			void this.bus.try(
				"track.end",
				{ playerId, player: this.playerResolver?.(playerId), track: finishedTrack, sessionId, reason: "end" },
				{ playerId, source: "AudioController" },
			);
		});
		slot.mixer = mixer;
		return mixer;
	}

	private attachListeners(slot: AudioSlot): void {
		slot.audioPlayer.on("stateChange", (oldState, newState) => {
			if (slot.disposed) return;
			if (oldState.status !== AudioPlayerStatus.Idle) {
				const oldResource = "resource" in oldState ? oldState.resource : undefined;
				const newResource = "resource" in newState ? newState.resource : undefined;
				if (newState.status === AudioPlayerStatus.Idle) {
					if (oldResource && !oldResource.playStream?.readableEnded) {
						clearPreparedPackets(slot.audioPlayer);
					}
				} else if (newResource && newResource !== oldResource) {
					clearPreparedPackets(slot.audioPlayer);
				}
			}
			const playerId = slot.playerId;
			this.bus.logLine(
				"debug",
				"[AudioController] " +
					`audioPlayer state: ${oldState.status} -> ${newState.status} (player=${playerId}, session=${slot.sessionId})`,
			);
			this.bus.emit(playerId, "state.changed", { from: oldState.status, to: newState.status }, "AudioController");

			if (newState.status === AudioPlayerStatus.Playing && oldState.status !== AudioPlayerStatus.Playing) {
				this.bus.emit(playerId, "audio.playing", { track: slot.activeTrack, resource: slot.activeResource }, "AudioController");
			}

			if (oldState.status !== AudioPlayerStatus.Idle && newState.status === AudioPlayerStatus.Idle) {
				const finishedTrack = slot.activeTrack;
				const playedMs = this.getPlaybackDurationMs(playerId);
				const sessionId = slot.sessionId;
				slot.activeResource = null;
				if (slot.mixer) {
					this.destroyMixer(slot);
				}
				this.bus.emit(playerId, "audio.idle", { track: finishedTrack }, "AudioController");
				if (slot.suppressEnd) {
					this.bus.logLine(
						"debug",
						"[AudioController] " + `audioPlayer idle suppressed (player=${playerId}, session=${sessionId})`,
					);
					slot.suppressEnd = false;
					return;
				}
				slot.activeTrack = null;
				slot.activeStream = null;
				this.checkEarlyEnd(playerId, finishedTrack, playedMs);
				this.bus.logLine(
					"debug",
					"[AudioController] " +
						`audioPlayer idle -> track.end (player=${playerId}, session=${sessionId}, played=${Math.round(playedMs)}ms, track="${finishedTrack?.title ?? "none"}")`,
				);
				void this.bus.try(
					"track.end",
					{ playerId, player: this.playerResolver?.(playerId), track: finishedTrack, sessionId, reason: "end" },
					{ playerId, source: "AudioController" },
				);
			}
		});

		slot.audioPlayer.on("error", (error) => {
			if (slot.disposed) return;
			const playerId = slot.playerId;
			this.bus.logLine(
				"warn",
				"[AudioController] " +
					`audioPlayer error (player=${playerId}): ${error instanceof Error ? error.message : String(error)}`,
			);
			this.bus.emit(playerId, "track.error", { error, track: slot.activeTrack }, "AudioController");
		});
	}

	private register(): void {
		this.bus.on("player.created", (payload: any, meta) => {
			if (!meta.playerId) return;
			const slot = this.ensure(meta.playerId, {
				volume: payload?.options?.volume,
				loudness: payload?.options?.loudnessNormalization,
			});
			this.configureFade(meta.playerId, payload?.options?.fade);
			if (payload && typeof payload === "object") {
				payload.audioPlayer = slot.audioPlayer;
			}
		});

		this.bus.register("AudioController", "resource.create", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			const slot = this.ensure(playerId);
			const streamInfo = ctx.input?.stream as StreamInfo | undefined;
			const track = ctx.input?.track ?? streamInfo?.track;
			if (streamInfo?.remote || streamInfo?.handle) return undefined;
			if (!streamInfo?.stream) {
				throw new Error("resource.create: streamInfo.stream is required");
			}
			const inputType = streamInfo.streamType ?? streamInfo.inputType ?? StreamType.Arbitrary;
			const crossfadeEnabled = Boolean(ctx.input?.player?.options?.crossfade?.enabled);
			const useMixer = Boolean(crossfadeEnabled || ctx.input?.player?.options?.tts?.mode === "priority");
			if (String(inputType).toLowerCase() === "raw") {
				if (!useMixer) {
					if (!streamInfo.stream.destroyed) streamInfo.stream.destroy();
					throw new TypeError("Raw audio input is unsupported; provide encoded audio");
				}
				const mixer = this.ensureMixer(slot);
				if (!slot.mixerResource || slot.mixerResource.ended) {
					slot.mixerResource = createAudioResource(mixer, {
						inputType: StreamType.Raw,
						metadata: (track ?? null) as Track,
						inlineVolume: false,
						silencePaddingFrames: 150,
					});
				}
				if (ctx.input) {
					ctx.input.resource = slot.mixerResource;
					ctx.input.pcmStream = streamInfo.stream;
				}
				return slot.mixerResource;
			}
			const resource = createAudioResource(streamInfo.stream, {
				inputType,
				metadata: (track ?? null) as Track,
				inlineVolume: true,
				silencePaddingFrames: 150,
			});
			for (const edge of (resource as any).edges ?? []) {
				const proto = Object.getPrototypeOf(edge);
				if (proto && typeof edge._writer === "object" && proto._write === Writable.prototype._write) {
					proto._write = function (this: any, chunk: any, encoding: BufferEncoding, cb: (err?: Error | null) => void) {
						if (!this.process || !this._writer || this._writer.destroyed) {
							cb();
							return;
						}
						this._writer._write(chunk, encoding, cb);
					};
				}
			}
			// Start at 0 if fade.in will ramp volume, otherwise set target volume immediately
			if (resource.volume) {
				resource.volume.setVolume(crossfadeEnabled ? 0 : this.computeTargetVolume(playerId, track));
			}
			if (ctx.input) ctx.input.resource = resource;
			// with crossfade on, fade.in already ramps; after a skip it must ramp even with crossfade off
			if (slot.fadeInNext && !crossfadeEnabled && resource.volume && ctx.input) {
				resource.volume.setVolume(0);
				this.envelopes.set(resource, 0);
				ctx.input.fadeInMs = slot.fadeInNext;
			}
			slot.fadeInNext = undefined;
			this.bus.logLine(
				"debug",
				"[AudioController] " +
					`resource created (player=${playerId}, type=${inputType}, inlineVolume=${Boolean(resource.volume)}, track="${track?.title ?? "unknown"}")`,
			);
			return resource;
		});

		// Where playback currently is: the flows for filter / seek rebuild the stream from here.
		this.bus.register("AudioController", "playback.position", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const slot = playerId ? this.slots.get(playerId) : undefined;
			if (!playerId || !slot) return { track: null, position: 0, active: false, loading: false, sessionId: 0 };
			if (slot.loadingTrack) {
				return {
					track: slot.loadingTrack,
					position: slot.pendingSeekMs ?? 0,
					active: false,
					loading: true,
					sessionId: slot.sessionId,
				};
			}
			const active = Boolean(slot.mixer && slot.mixerSlotId) || Boolean(slot.activeResource && !slot.activeResource.ended);
			return {
				track: slot.activeTrack,
				position: this.getPlaybackDurationMs(playerId),
				active,
				loading: false,
				sessionId: slot.sessionId,
			};
		});

		this.bus.register("AudioController", "session.begin", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const reason = new BusExecError("LANE_REPLACED", "Aborted by new playback session", {
				execName: "session.begin",
				playerId,
			});
			this.bus.abortLane(playerId, "stream", reason);
			this.bus.abortLane(playerId, "seek", reason);
			this.bus.abortLane(playerId, "related", reason);
			const slot = this.ensure(playerId);
			slot.sessionId++;
			const mySession = slot.sessionId;
			slot.loadingTrack = ctx.input?.track ?? null;
			slot.activeTrack = null;
			slot.pendingSeekMs =
				typeof ctx.input?.position === "number" && Number.isFinite(ctx.input.position) && ctx.input.position > 0 ?
					Math.floor(ctx.input.position)
				:	null;
			if (ctx.input) ctx.input.sessionId = mySession;
			ctx.signal?.addEventListener(
				"abort",
				() => {
					if (slot.sessionId === mySession) {
						slot.loadingTrack = null;
						slot.pendingSeekMs = null;
					}
				},
				{ once: true },
			);
			return mySession;
		});

		this.bus.register(
			"AudioController",
			"seek.pending",
			(ctx: ExecContext<{ playerId?: string; sessionId?: number; position?: number }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return false;
				const slot = this.slots.get(playerId);
				if (!slot || !slot.loadingTrack) return false;
				if (typeof ctx.input?.sessionId === "number" && ctx.input.sessionId !== slot.sessionId) return false;
				slot.pendingSeekMs = Math.max(0, Math.floor(Number(ctx.input?.position) || 0));
				return true;
			},
		);

		this.bus.register("AudioController", "seek.syncPending", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId || !ctx.input) return;
			const slot = this.slots.get(playerId);
			if (!slot || slot.pendingSeekMs === null) return;
			if (typeof ctx.input.sessionId === "number" && ctx.input.sessionId !== slot.sessionId) return;
			ctx.input.position = slot.pendingSeekMs;
			slot.pendingSeekMs = null;
		});

		this.bus.on("queue.ended", (_payload, meta) => {
			const slot = meta.playerId ? this.slots.get(meta.playerId) : undefined;
			if (slot) {
				slot.loadingTrack = null;
				slot.pendingSeekMs = null;
			}
		});

		this.bus.on("flow.error", (payload: { flow?: string; state?: PlayFlowState }) => {
			if (payload?.flow !== "play.start") return;
			const playerId = payload.state?.playerId;
			const slot = playerId ? this.slots.get(playerId) : undefined;
			if (!slot) return;
			const sessionId = payload.state?.sessionId;
			if (typeof sessionId === "number" && slot.sessionId === sessionId) {
				slot.loadingTrack = null;
				slot.pendingSeekMs = null;
			}
		});

		// A failed reposition must not leave the end of the track suppressed, or the queue never advances.
		this.bus.on("flow.error", (payload: { flow?: string; state?: PlayFlowState; error?: unknown }) => {
			if (payload?.flow !== "stream.reposition") return;
			// an aborted run was replaced by skip/stop/another seek, which owns the player now
			const { error, state } = payload;
			if (isBusExecError(error) && ["LANE_REPLACED", "ABORTED", "DISPOSED"].includes(error.code)) return;
			const playerId = state?.playerId;
			const slot = playerId ? this.slots.get(playerId) : undefined;
			if (!playerId || !slot || state?.sessionId !== slot.sessionId) return;
			slot.suppressEnd = false;
			const dead = slot.audioPlayer.state.status === AudioPlayerStatus.Idle || (slot.mixer && slot.mixerSlotId === null);
			// still playing: keep the old audio, its end will be reported as usual
			if (!dead || !slot.activeTrack) return;
			const track = slot.activeTrack;
			slot.activeTrack = null;
			slot.activeStream = null;
			slot.activeResource = null;
			void this.bus.try(
				"track.end",
				{ playerId, player: this.playerResolver?.(playerId), track, sessionId: slot.sessionId, reason: "error" },
				{ playerId, source: "AudioController" },
			);
		});

		this.bus.register("AudioController", "audio.play", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.ensure(playerId);
			if (typeof ctx.input?.sessionId === "number" && ctx.input.sessionId !== slot.sessionId) {
				return;
			}
			const lateSeekMs = slot.pendingSeekMs;
			slot.loadingTrack = null;
			slot.pendingSeekMs = null;
			const resource = ctx.input?.resource as AudioResource | undefined;
			const track = ctx.input?.track ?? (resource?.metadata as Track | undefined) ?? null;
			if (lateSeekMs !== null && track && !track.isLive && resource) {
				slot.activeTrack = track;
				slot.activeStream = ctx.input?.stream ?? null;
				await ctx.exec("stream.reposition", {
					playerId,
					player: ctx.input?.player,
					track,
					position: lateSeekMs,
					reason: "seek",
				});
				return;
			}
			if (!resource) {
				if (ctx.input?.stream?.handle) {
					slot.activeTrack = track;
					slot.activeStream = ctx.input.stream;
					slot.activeResource = null;
					slot.sessionId++;
					if (ctx.input) ctx.input.sessionId = slot.sessionId;
					slot.startOffsetMs = Math.max(0, Number(ctx.input?.position) || 0);
					slot.suppressEnd = false;
					this.bus.emit(playerId, "remote.enter", { track }, "AudioController");
					await ctx.input.stream.handle.play();
					this.bus.emit(playerId, "track.started", { track, sessionId: slot.sessionId }, "AudioController");
					return;
				}
				throw new Error("audio.play: resource is required");
			}
			this.bus.emit(playerId, "remote.exit", {}, "AudioController");
			this.endRetire(slot);
			slot.sessionId++;
			if (ctx.input) ctx.input.sessionId = slot.sessionId;
			slot.startOffsetMs = Math.max(0, Number(ctx.input?.position) || 0);
			slot.activeTrack = track;
			slot.activeStream = ctx.input?.stream ?? null;
			slot.suppressEnd = false;

			if (slot.mixer && ctx.input?.pcmStream && resource === slot.mixerResource) {
				const slotId = `${track?.id ?? "track"}:${slot.sessionId}`;
				const lufs = this.computeLoudnessFactor(playerId, track) * slot.duckFactor;
				const crossfadeMs = typeof ctx.input?.crossfadeMs === "number" ? ctx.input.crossfadeMs : 0;
				const fadeInMs =
					typeof ctx.input?.fadeInMs === "number" ? ctx.input.fadeInMs
					: ctx.input?.player?.options?.crossfade?.enabled ?
						(ctx.input.player.options.crossfade.durationMs ?? PLAYER_DEFAULTS.crossfade.durationMs)
					:	0;
				if (ctx.input?.crossfade && slot.mixer.activeSlots().length > 0) {
					slot.mixerSlotId = slotId;
					slot.mixer.crossfadeTo(ctx.input.pcmStream, {
						id: slotId,
						ms: crossfadeMs,
						gain: lufs,
						exclude: (id) => id.startsWith("tts:"),
					});
				} else {
					for (const oldId of slot.mixer.activeSlots()) {
						if (!oldId.startsWith("tts:")) slot.mixer.removeSlot(oldId);
					}
					slot.mixerSlotId = slotId;
					slot.mixer.play(ctx.input.pcmStream, { id: slotId, fadeInMs, gain: lufs });
				}
				if (slot.activeResource !== resource || slot.audioPlayer.state.status === AudioPlayerStatus.Idle) {
					slot.activeResource = resource;
					slot.audioPlayer.play(resource);
				}
				this.bus.emit(playerId, "track.started", { track, sessionId: slot.sessionId }, "AudioController");
				return;
			}

			if (slot.mixer) this.destroyMixer(slot);
			slot.activeResource = resource;
			slot.audioPlayer.play(resource);
			this.bus.logLine(
				"debug",
				"[AudioController] " +
					`audioPlayer.play (player=${playerId}, session=${slot.sessionId}, volume=${slot.volume}%, track="${track?.title ?? "unknown"}")`,
			);
			this.bus.emit(playerId, "track.started", { track, sessionId: slot.sessionId }, "AudioController");
		});

		this.bus.register("AudioController", "audio.pause", async (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot) return false;
			if (slot.activeStream?.handle?.pause) {
				await slot.activeStream.handle.pause();
				this.bus.emit(playerId, "player.paused", { track: slot.activeTrack }, "AudioController");
				return true;
			}
			const ok = slot.audioPlayer.pause();
			if (ok) this.bus.emit(playerId, "player.paused", { track: slot.activeTrack }, "AudioController");
			return ok;
		});

		this.bus.register("AudioController", "audio.resume", async (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot) return false;
			if (slot.activeStream?.handle?.resume) {
				await slot.activeStream.handle.resume();
				this.bus.emit(playerId, "player.resumed", { track: slot.activeTrack }, "AudioController");
				return true;
			}
			const ok = slot.audioPlayer.unpause();
			if (ok) this.bus.emit(playerId, "player.resumed", { track: slot.activeTrack }, "AudioController");
			return ok;
		});

		this.bus.register(
			"AudioController",
			"audio.suppressEnd",
			(ctx: ExecContext<{ playerId?: string; bumpSession?: boolean; sessionId?: number }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const slot = playerId ? this.slots.get(playerId) : undefined;
				if (!slot) return false;
				slot.suppressEnd = true;
				if (ctx.input?.bumpSession !== false) slot.sessionId++;
				if (ctx.input) ctx.input.sessionId = slot.sessionId;
				return true;
			},
		);

		this.bus.register(
			"AudioController",
			"audio.stop",
			(ctx: ExecContext<{ playerId?: string; force?: boolean; suppressEnd?: boolean; keepSpeech?: boolean }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return false;
				const slot = this.slots.get(playerId);
				if (!slot) return false;
				this.endRetire(slot);
				slot.fadeInNext = undefined;
				if (ctx.input?.suppressEnd !== false) slot.suppressEnd = true;
				slot.sessionId++;
				slot.loadingTrack = null;
				slot.pendingSeekMs = null;
				// a track change (skip, previous) drops the music only; stop() and destroy() drop speech too
				if (ctx.input?.keepSpeech && hasSpeech(slot)) {
					slot.mixerSlotId = null;
					for (const id of slot.mixer!.activeSlots()) if (!isSpeechSlot(id)) slot.mixer!.removeSlot(id);
					slot.activeTrack = null;
					slot.activeResource = null;
					slot.activeStream = null;
					slot.retiring = { timer: this.armStop(slot, SPEECH_POLL_MS), release: () => {} };
					return true;
				}
				if (slot.mixer) {
					if (typeof slot.mixer.activeSlots === "function") {
						for (const id of slot.mixer.activeSlots()) slot.mixer.removeSlot(id);
					}
					slot.mixerSlotId = null;
					if (ctx.input?.force !== false) this.destroyMixer(slot);
				}
				if (slot.activeStream?.handle?.stop) {
					void Promise.resolve(slot.activeStream.handle.stop()).catch(() => {});
				}
				const ok = slot.audioPlayer.stop(ctx.input?.force ?? true);
				slot.activeTrack = null;
				slot.activeResource = null;
				slot.activeStream = null;
				return ok;
			},
		);

		this.bus.register("AudioController", "remote.seek", async (ctx: ExecContext<{ playerId?: string; position?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot?.activeStream?.handle?.seek) return false;
			const position = Math.max(0, Number(ctx.input?.position) || 0);
			await slot.activeStream.handle.seek(position);
			slot.startOffsetMs = position;
			return true;
		});

		this.bus.register(
			"AudioController",
			"remote.end",
			async (ctx: ExecContext<{ playerId?: string; player?: any; track?: Track | null; reason?: string }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.slots.get(playerId);
				if (!slot || slot.disposed) return;
				if (!slot.activeStream?.remote && !slot.activeStream?.handle) return;
				const finishedTrack = ctx.input?.track ?? slot.activeTrack;
				const sessionId = slot.sessionId;
				slot.activeTrack = null;
				slot.activeResource = null;
				slot.activeStream = null;
				if (slot.suppressEnd) {
					slot.suppressEnd = false;
					return;
				}
				this.bus.emit(playerId, "audio.idle", { track: finishedTrack }, "AudioController");
				await this.bus.try(
					"track.end",
					{
						playerId,
						player: ctx.input?.player ?? this.playerResolver?.(playerId),
						track: finishedTrack,
						sessionId,
						reason: ctx.input?.reason ?? "end",
					},
					{ playerId, source: "AudioController" },
				);
			},
		);

		this.bus.register("AudioController", "audio.retire", (ctx: ExecContext<{ playerId?: string; release?: () => void }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const slot = playerId ? this.slots.get(playerId) : undefined;
			return slot ? this.retire(slot, ctx.input?.release ?? (() => {})) : false;
		});

		this.bus.register("AudioController", "volume.set", (ctx: ExecContext<{ playerId?: string; volume: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			return this.setVolume(playerId, ctx.input?.volume);
		});
	}
}
