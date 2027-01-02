import { Readable } from "node:stream";

/**
 * PCM mixer used for real crossfade: several PCM sources (s16le, 48 kHz, stereo by default) are summed into ONE
 * continuous PCM stream with per-source gain ramps and a master gain.
 *
 * Why PCM: Opus packets cannot be added together, and a `VoiceConnection` plays only one `AudioPlayer`. So the overlap
 * has to be mixed before encoding. The mixer output is meant to be wrapped once per player:
 *
 *   createAudioResource(mixer, { inputType: StreamType.Raw, inlineVolume: false })
 *
 * (the Opus encoder is then the only codec stage; volume is the mixer's master gain, so no VolumeTransformer).
 *
 * Pull based: a frame is produced only when every active slot has a full frame buffered (or has ended), so a slow source
 * stalls the mix instead of being skipped; `underrunSilenceMs` keeps the consumer fed with silence meanwhile.
 */

export type CrossfadeCurve = "equal-power" | "linear";

export interface PcmMixerOptions {
	sampleRate?: number;
	channels?: number;
	/** Frame size, default 20 ms (one Opus packet). */
	frameMs?: number;
	/** Per-slot buffer limit before the source is paused (back-pressure). Default 1000 ms. */
	maxBufferedMs?: number;
	/** Initial master gain (1 = unchanged, up to 2). */
	masterGain?: number;
	curve?: CrossfadeCurve;
	/** Push a silent frame after this long without data from a slot (0 = just wait). Default 40 ms. */
	underrunSilenceMs?: number;
}

export type SlotEndReason = "ended" | "faded" | "removed" | "error";

export interface SlotEvent {
	id: string;
	reason: SlotEndReason;
	/** Audio actually mixed for this slot (ms). */
	playedMs: number;
	error?: Error;
}

export interface PlaySlotOptions {
	id: string;
	/** Fade the new slot in over this long (0 = full gain at once). */
	fadeInMs?: number;
	/** Target per-slot gain (e.g. loudness normalization factor). Default 1. */
	gain?: number;
}

export interface CrossfadeOptions extends PlaySlotOptions {
	/** Length of the overlap: the playing slots fade out while the new one fades in. */
	ms: number;
	/** Optional predicate to keep specific slots (e.g. active TTS) out of the crossfade fade-out. */
	exclude?: (id: string) => boolean;
}

/** S-shaped curve (golden-ratio exponent) shared by both volume ramps. */
export function easeVolume(t: number): number {
	const phi = (1 + Math.sqrt(5)) / 2;
	const up = Math.pow(t, phi);
	return up / (up + Math.pow(1 - t, phi));
}

interface Ramp {
	from: number;
	to: number;
	total: number; // sample frames
	done: number;
}

class Slot {
	public readonly chunks: Buffer[] = [];
	public buffered = 0;
	public carryByte: number | null = null;
	public ended = false;
	public paused = false;
	public playedFrames = 0;
	public gain: number;
	public ramp: Ramp | null = null;
	public removeWhenRampDone = false;
	public error?: Error;

	public constructor(
		public readonly id: string,
		public readonly source: Readable,
		gain = 1,
	) {
		this.gain = Number.isFinite(gain) ? Math.max(0, gain) : 1;
	}
}

const clamp16 = (v: number) =>
	v > 32767 ? 32767
	: v < -32768 ? -32768
	: v;

export class PcmCrossfadeMixer extends Readable {
	private readonly slots: Slot[] = [];
	private readonly frameBytes: number;
	private readonly samplesPerFrame: number;
	private readonly sampleFramesPerFrame: number;
	private readonly channels: number;
	private readonly maxBufferedBytes: number;
	private readonly curve: CrossfadeCurve;
	private readonly underrunSilenceMs: number;
	private readonly frameMs: number;
	private masterGain: number;
	private masterRamp: Ramp | null = null;
	private waiting = false;
	private pumping = false;
	private silenceTimer: ReturnType<typeof setTimeout> | null = null;
	private finishWhenEmpty = true;
	private idleEmitted = false;

	public constructor(options: PcmMixerOptions = {}) {
		super({ highWaterMark: 3840 * 10 });
		const sampleRate = options.sampleRate ?? 48_000;
		this.channels = options.channels ?? 2;
		this.frameMs = options.frameMs ?? 20;
		this.sampleFramesPerFrame = Math.round((sampleRate * this.frameMs) / 1000);
		this.samplesPerFrame = this.sampleFramesPerFrame * this.channels;
		this.frameBytes = this.samplesPerFrame * 2;
		this.maxBufferedBytes = Math.round((options.maxBufferedMs ?? 1000) / this.frameMs) * this.frameBytes;
		this.masterGain = Math.max(0, Math.min(2, options.masterGain ?? 1));
		this.curve = options.curve ?? "equal-power";
		this.underrunSilenceMs = options.underrunSilenceMs ?? this.frameMs;
	}

	// ───────────────────────────── control ─────────────────────────────

	/** Start a slot next to the ones that are already playing (they keep their gain). */
	public play(source: Readable, options: PlaySlotOptions): void {
		const targetGain = options.gain !== undefined && Number.isFinite(options.gain) ? Math.max(0, options.gain) : 1;
		const slot = this.addSlot(source, options.id, targetGain);
		const ms = options.fadeInMs ?? 0;
		if (ms > 0) this.startRamp(slot, 0, targetGain, ms);
		this.kick();
	}

	/** Fade every playing slot out over `ms` while the new slot fades in over the same time. */
	public crossfadeTo(source: Readable, options: CrossfadeOptions): void {
		for (const slot of [...this.slots]) {
			if (slot.removeWhenRampDone) continue;
			if (options.exclude?.(slot.id)) continue;
			if (options.ms <= 0) {
				this.finishSlot(slot, "removed");
				continue;
			}
			this.startRamp(slot, slot.gain, 0, options.ms);
			slot.removeWhenRampDone = true;
		}
		this.play(source, { id: options.id, fadeInMs: options.ms, gain: options.gain });
	}

	/** Ramp an existing slot's gain without removing it (e.g. ducking music under TTS). */
	public setSlotGain(id: string, gain: number, rampMs = 300): boolean {
		const slot = this.slots.find((s) => s.id === id);
		if (!slot) return false;
		const target = Number.isFinite(gain) ? Math.max(0, gain) : slot.gain;
		if (rampMs <= 0) {
			slot.gain = target;
			slot.ramp = null;
			return true;
		}
		this.startRamp(slot, slot.gain, target, rampMs);
		return true;
	}

	/** Fade all slots to silence and remove them. */
	public fadeOut(ms: number, exclude?: (id: string) => boolean): void {
		for (const slot of [...this.slots]) {
			if (exclude?.(slot.id)) continue;
			if (ms <= 0) this.finishSlot(slot, "removed");
			else {
				this.startRamp(slot, slot.gain, 0, ms);
				slot.removeWhenRampDone = true;
			}
		}
		this.kick();
	}

	/** Remove one slot at once (skip). */
	public removeSlot(id: string): boolean {
		const slot = this.slots.find((s) => s.id === id);
		if (!slot) return false;
		this.finishSlot(slot, "removed");
		this.kick();
		return true;
	}

	/** Live volume: smooth ramp (default 30 ms) to avoid clicks. */
	public setMasterGain(gain: number, rampMs = 30): void {
		const target = Math.max(0, Math.min(2, gain));
		if (rampMs <= 0) {
			this.masterGain = target;
			this.masterRamp = null;
			return;
		}
		this.masterRamp = { from: this.masterGain, to: target, total: this.msToSampleFrames(rampMs), done: 0 };
	}

	/** Keep the stream open when no slot is left (wait for the next `play`) instead of ending it. */
	public setHoldOpen(hold: boolean): void {
		this.finishWhenEmpty = !hold;
		if (!hold) this.kick();
	}

	public positionMs(id: string): number | null {
		const slot = this.slots.find((s) => s.id === id);
		return slot ? slot.playedFrames * this.frameMs : null;
	}

	public activeSlots(): string[] {
		return this.slots.map((s) => s.id);
	}

	public bufferedBytes(id?: string): number {
		return this.slots.filter((s) => id === undefined || s.id === id).reduce((n, s) => n + s.buffered, 0);
	}

	// ───────────────────────────── Readable ─────────────────────────────

	public override _read(): void {
		this.pump();
	}

	public override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
		if (this.silenceTimer) clearTimeout(this.silenceTimer);
		for (const slot of [...this.slots]) this.disposeSlot(slot);
		this.slots.length = 0;
		callback(error);
	}

	// ───────────────────────────── internals ─────────────────────────────

	private addSlot(source: Readable, id: string, gain: number): Slot {
		if (this.slots.some((s) => s.id === id)) throw new Error(`PcmCrossfadeMixer: slot "${id}" already exists`);
		const slot = new Slot(id, source, gain);
		this.slots.push(slot);
		this.idleEmitted = false;
		source.on("data", (chunk: Buffer) => {
			if (!chunk.length) return;
			slot.chunks.push(chunk);
			slot.buffered += chunk.length;
			if (slot.buffered >= this.maxBufferedBytes && !slot.paused) {
				slot.paused = true;
				source.pause();
			}
			this.kick();
		});
		source.once("end", () => {
			slot.ended = true;
			this.kick();
		});
		source.once("error", (error: Error) => {
			slot.error = error;
			slot.ended = true;
			this.kick();
		});
		source.once("close", () => {
			slot.ended = true;
			this.kick();
		});
		this.emit("slotStart", { id });
		return slot;
	}

	private startRamp(slot: Slot, from: number, to: number, ms: number): void {
		slot.gain = from;
		slot.ramp = { from, to, total: Math.max(1, this.msToSampleFrames(ms)), done: 0 };
	}

	private msToSampleFrames(ms: number): number {
		return Math.round((ms / 1000) * ((this.sampleFramesPerFrame * 1000) / this.frameMs));
	}

	private curveGain(from: number, to: number, t: number): number {
		if (this.curve === "linear") return from + (to - from) * t;
		// equal power between the two gains
		const fadingOut = to < from;
		const hi = Math.max(from, to);
		const shape = fadingOut ? Math.cos((t * Math.PI) / 2) : Math.sin((t * Math.PI) / 2);
		return fadingOut ? to + (hi - to) * shape : from + (to - from) * shape;
	}

	private kick(): void {
		if (this.waiting) {
			this.waiting = false;
			this.pump();
		}
	}

	private pump(): void {
		if (this.pumping || this.destroyed) return;
		this.pumping = true;
		try {
			for (;;) {
				if (this.silenceTimer) {
					clearTimeout(this.silenceTimer);
					this.silenceTimer = null;
				}
				this.reapFinished();
				if (this.slots.length === 0) {
					if (!this.idleEmitted) {
						this.idleEmitted = true;
						this.emit("idle");
					}
					if (this.finishWhenEmpty) this.push(null);
					else this.waiting = true;
					return;
				}
				const hasReadySlot = this.slots.some((s) => s.ended || s.buffered >= this.frameBytes);
				if (!hasReadySlot) {
					this.waiting = true;
					this.scheduleSilence();
					return;
				}
				this.waiting = false;
				if (!this.push(this.mixFrame())) return;
			}
		} finally {
			this.pumping = false;
		}
	}

	private scheduleSilence(): void {
		if (this.underrunSilenceMs <= 0 || this.silenceTimer) return;
		this.silenceTimer = setTimeout(() => {
			this.silenceTimer = null;
			if (this.waiting && !this.destroyed) {
				this.waiting = false;
				if (!this.push(Buffer.alloc(this.frameBytes))) {
					this.waiting = false;
					return;
				}
				this.pump();
			}
		}, this.underrunSilenceMs);
	}

	private takeFrame(slot: Slot): Int16Array {
		const out = new Int16Array(this.samplesPerFrame);
		let sampleIdx = 0;
		let bytesRemaining = this.frameBytes;

		while (bytesRemaining >= 2 && (slot.chunks.length > 0 || slot.carryByte !== null)) {
			if (slot.carryByte !== null) {
				if (slot.chunks.length === 0) break;
				const head = slot.chunks[0];
				if (head.length === 0) {
					slot.chunks.shift();
					continue;
				}
				const lo = slot.carryByte;
				const hi = head[0];
				slot.carryByte = null;
				const raw = lo | (hi << 8);
				out[sampleIdx++] = raw >= 0x8000 ? raw - 0x10000 : raw;
				bytesRemaining -= 2;
				slot.buffered -= 1;
				if (head.length === 1) slot.chunks.shift();
				else slot.chunks[0] = head.subarray(1);
				continue;
			}

			const head = slot.chunks[0];
			if (head.length === 0) {
				slot.chunks.shift();
				continue;
			}

			const take = Math.min(bytesRemaining, head.length);
			const even = take & ~1;
			for (let i = 0; i < even; i += 2) {
				out[sampleIdx++] = head.readInt16LE(i);
			}
			bytesRemaining -= even;
			slot.buffered -= even;

			if (even < take && take === head.length) {
				// Odd trailing byte at the end of this chunk: save it to pair with the next chunk's first byte.
				slot.carryByte = head[even];
				slot.buffered -= 1;
				slot.chunks.shift();
			} else if (even === head.length) {
				slot.chunks.shift();
			} else if (even > 0) {
				slot.chunks[0] = head.subarray(even);
			}
		}

		if (slot.paused && slot.buffered < this.maxBufferedBytes / 2 && !slot.source.destroyed) {
			slot.paused = false;
			slot.source.resume();
		}
		return out;
	}

	private mixFrame(): Buffer {
		const acc = new Float64Array(this.samplesPerFrame);
		const ch = this.channels;
		for (const slot of [...this.slots]) {
			if (!slot.ended && slot.buffered < this.frameBytes) continue;
			const samples = this.takeFrame(slot);
			for (let f = 0; f < this.sampleFramesPerFrame; f++) {
				let g = slot.gain;
				if (slot.ramp) {
					const r = slot.ramp;
					const t = Math.min(1, (r.done + 1) / r.total);
					g = this.curveGain(r.from, r.to, t);
					r.done++;
					if (r.done >= r.total) {
						slot.gain = r.to;
						slot.ramp = null;
					}
				}
				const base = f * ch;
				for (let c = 0; c < ch; c++) acc[base + c] += samples[base + c] * g;
			}
			slot.playedFrames++;
			if (slot.removeWhenRampDone && !slot.ramp) this.finishSlot(slot, "faded");
		}
		const out = new Int16Array(this.samplesPerFrame);
		for (let f = 0; f < this.sampleFramesPerFrame; f++) {
			let m = this.masterGain;
			if (this.masterRamp) {
				const r = this.masterRamp;
				const t = Math.min(1, (r.done + 1) / r.total);
				m = r.from + (r.to - r.from) * easeVolume(t);
				r.done++;
				this.masterGain = m;
				if (r.done >= r.total) this.masterRamp = null;
			}
			const base = f * ch;
			for (let c = 0; c < ch; c++) out[base + c] = clamp16(Math.round(acc[base + c] * m));
		}
		return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
	}

	private reapFinished(): void {
		for (const slot of [...this.slots]) {
			if (slot.ended && slot.buffered === 0) this.finishSlot(slot, slot.error ? "error" : "ended");
		}
	}

	private finishSlot(slot: Slot, reason: SlotEndReason): void {
		const index = this.slots.indexOf(slot);
		if (index < 0) return;
		this.slots.splice(index, 1);
		this.disposeSlot(slot);
		const event: SlotEvent = { id: slot.id, reason, playedMs: slot.playedFrames * this.frameMs, error: slot.error };
		this.emit("slotEnd", event);
	}

	private disposeSlot(slot: Slot): void {
		slot.chunks.length = 0;
		slot.buffered = 0;
		slot.carryByte = null;
		slot.source.removeAllListeners("data");
		slot.source.on("error", () => undefined); // late errors of a removed source must not crash the process
		if (!slot.source.destroyed) slot.source.destroy();
	}
}
