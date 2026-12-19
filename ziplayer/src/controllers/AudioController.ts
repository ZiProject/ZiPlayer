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
import type { Bus, BusOwner, ExecContext } from "../bus";
import type { PlayerOptions, StreamInfo, Track } from "../types";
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
	audioPlayer: AudioPlayer;
	activeResource: AudioResource | null;
	activeTrack: Track | null;
	volume: number;
	loudness?: PlayerOptions["loudnessNormalization"];
	sessionId: number;
	suppressEnd: boolean;
	disposed: boolean;
}

/**
 * Owns `AudioPlayer`, `AudioResource` creation, volume/loudness application, and passive `AudioPlayer` idle -> `track.end`.
 */
export class AudioController {
	private readonly b: BusOwner;
	private readonly slots = new Map<string, AudioSlot>();

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("AudioController");
		this.register();
	}

	public ensure(playerId: string, opts: { volume?: number; loudness?: PlayerOptions["loudnessNormalization"] } = {}): AudioSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			const audioPlayer = createAudioPlayer({
				behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
			});
			slot = {
				audioPlayer,
				activeResource: null,
				activeTrack: null,
				volume: this.clampVolume(opts.volume ?? 100),
				loudness: opts.loudness,
				sessionId: 0,
				suppressEnd: false,
				disposed: false,
			};
			this.slots.set(playerId, slot);
			this.attachListeners(playerId, slot);
		} else {
			if (opts.volume !== undefined) slot.volume = this.clampVolume(opts.volume);
			if (opts.loudness !== undefined) slot.loudness = opts.loudness;
		}
		return slot;
	}

	public get(playerId: string): AudioSlot | undefined {
		return this.slots.get(playerId);
	}

	public getAudioPlayer(playerId: string): AudioPlayer | undefined {
		return this.slots.get(playerId)?.audioPlayer;
	}

	public computeTargetVolume(playerId: string, track?: Track | null, gain = 1): number {
		const slot = this.slots.get(playerId);
		const base = (slot?.volume ?? 100) / 100;
		const loudness = slot?.loudness;
		let factor = 1;
		if (loudness?.enabled && track) {
			const measuredLUFS = Number(track.metadata?.lufs);
			if (Number.isFinite(measuredLUFS)) {
				const target = loudness.targetLUFS ?? -14;
				const maxBoost = loudness.maxBoostDb ?? 6;
				const maxCut = loudness.maxCutDb ?? 12;
				const correctionDb = Math.min(maxBoost, Math.max(-maxCut, target - measuredLUFS));
				factor = Math.pow(10, correctionDb / 20);
			}
		}
		return Math.max(0, base * factor * Math.max(0, Math.min(1, gain)));
	}

	public setVolume(playerId: string, volume: number): boolean {
		if (!Number.isFinite(volume) || volume < 0 || volume > 200) return false;
		const slot = this.ensure(playerId);
		const oldVolume = slot.volume;
		slot.volume = Math.round(volume);
		if (slot.activeResource?.volume) {
			slot.activeResource.volume.setVolume(this.computeTargetVolume(playerId, slot.activeTrack));
		}
		if (slot.volume !== oldVolume) {
			this.b.emit(playerId, "volume.changed", { oldVolume, newVolume: slot.volume });
		}
		return true;
	}

	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		slot.disposed = true;
		slot.suppressEnd = true;
		try {
			slot.audioPlayer.stop(true);
		} catch {}
		slot.activeResource = null;
		slot.activeTrack = null;
		this.slots.delete(playerId);
	}

	public dispose(): void {
		this.b.dispose();
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private clampVolume(v: number): number {
		if (!Number.isFinite(v)) return 100;
		return Math.max(0, Math.min(200, Math.round(v)));
	}

	private attachListeners(playerId: string, slot: AudioSlot): void {
		slot.audioPlayer.on("stateChange", (oldState, newState) => {
			if (slot.disposed) return;
			this.b.emit(playerId, "state.changed", { from: oldState.status, to: newState.status });

			if (newState.status === AudioPlayerStatus.Playing && oldState.status !== AudioPlayerStatus.Playing) {
				this.b.emit(playerId, "audio.playing", { track: slot.activeTrack, resource: slot.activeResource });
			}

			if (oldState.status !== AudioPlayerStatus.Idle && newState.status === AudioPlayerStatus.Idle) {
				const finishedTrack = slot.activeTrack;
				const sessionId = slot.sessionId;
				slot.activeResource = null;
				this.b.emit(playerId, "audio.idle", { track: finishedTrack });
				if (slot.suppressEnd) {
					slot.suppressEnd = false;
					return;
				}
				void this.b.try("track.end", { playerId, track: finishedTrack, sessionId, reason: "end" });
			}
		});

		slot.audioPlayer.on("error", (error) => {
			if (slot.disposed) return;
			this.b.emit(playerId, "track.error", { error, track: slot.activeTrack });
		});
	}

	private register(): void {
		this.b.reg("resource.create", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			this.ensure(playerId);
			const streamInfo = ctx.input?.stream as StreamInfo | undefined;
			const track = ctx.input?.track ?? streamInfo?.track;
			if (!streamInfo?.stream) {
				if (streamInfo?.remote || streamInfo?.handle) return undefined;
				throw new Error("resource.create: streamInfo.stream is required");
			}
			const inputType = streamInfo.streamType ?? streamInfo.inputType ?? StreamType.Arbitrary;
			if (String(inputType).toLowerCase() === "raw") {
				if (!streamInfo.stream.destroyed) streamInfo.stream.destroy();
				throw new TypeError("Raw audio input is unsupported; provide encoded audio");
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
			const fadeEnabled = Boolean(ctx.input?.player?.options?.crossfade?.enabled);
			resource.volume?.setVolume(fadeEnabled ? 0 : this.computeTargetVolume(playerId, track));
			if (ctx.input) ctx.input.resource = resource;
			return resource;
		});

		this.b.reg("audio.play", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.ensure(playerId);
			const resource = ctx.input?.resource as AudioResource | undefined;
			const track = ctx.input?.track ?? (resource?.metadata as Track | undefined) ?? null;
			if (!resource) {
				if (ctx.input?.stream?.handle) {
					slot.activeTrack = track;
					slot.sessionId++;
					void ctx.input.stream.handle.play();
					this.b.emit(playerId, "track.started", { track, sessionId: slot.sessionId });
					return;
				}
				throw new Error("audio.play: resource is required");
			}
			slot.sessionId++;
			if (ctx.input) ctx.input.sessionId = slot.sessionId;
			slot.activeResource = resource;
			slot.activeTrack = track;
			slot.suppressEnd = false;
			slot.audioPlayer.play(resource);
			this.b.emit(playerId, "track.started", { track, sessionId: slot.sessionId });
		});

		this.b.reg("audio.pause", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot) return false;
			const ok = slot.audioPlayer.pause();
			if (ok) this.b.emit(playerId, "player.paused", { track: slot.activeTrack });
			return ok;
		});

		this.b.reg("audio.resume", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot) return false;
			const ok = slot.audioPlayer.unpause();
			if (ok) this.b.emit(playerId, "player.resumed", { track: slot.activeTrack });
			return ok;
		});

		this.b.reg("audio.stop", (ctx: ExecContext<{ playerId?: string; force?: boolean; suppressEnd?: boolean }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.slots.get(playerId);
			if (!slot) return false;
			if (ctx.input?.suppressEnd !== false) slot.suppressEnd = true;
			slot.sessionId++;
			const ok = slot.audioPlayer.stop(ctx.input?.force ?? true);
			slot.activeResource = null;
			return ok;
		});

		this.b.reg("volume.set", (ctx: ExecContext<{ playerId?: string; volume: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			return this.setVolume(playerId, ctx.input?.volume);
		});
	}
}
