import { StreamType } from "@discordjs/voice";
import { spawn, type ChildProcess } from "child_process";
import ffmpegStaticPath from "ffmpeg-static";
import type { Readable } from "stream";
import { resolveFfmpegExecutable } from "../audio/ffmpegLimits";
import { allocateLocalPort, FfmpegVolumeControl, probeAzmqSupport } from "../audio/ffmpegVolume";
import { openSafeHttpStream } from "../audio/urlSafety";
import type { Bus, ExecContext, BusOwner } from "../bus";
import { PREDEFINED_FILTERS, normalizeStreamInfo } from "../types";
import type { AudioFilter, StreamInfo, Track } from "../types";
import type { PlayFlowState } from "./types";

const ALLOWED_FILTERS = new Set([
	"bass",
	"treble",
	"equalizer",
	"volume",
	"aecho",
	"atempo",
	"asetrate",
	"tremolo",
	"vibrato",
	"loudnorm",
	"highpass",
	"lowpass",
	"aresample",
	"stereotools",
]);

export function isSafeCustomFilter(f: string): boolean {
	if (!f || f.length > 1000 || /[\\'"\u0000-\u001f]/.test(f)) return false;
	return f.split(/[,;]/).every((p) =>
		ALLOWED_FILTERS.has(
			p
				.replace(/^\s*\[[^\]]*\]/, "")
				.split("=")[0]
				.trim()
				.toLowerCase(),
		),
	);
}

interface PlayerStreamSlot {
	current: StreamInfo | null;
	filters: AudioFilter[];
	ffmpegProcess: ChildProcess | null;
	ffmpegPath?: string | null;
}

function resolveFilterInput(filter: string | AudioFilter): AudioFilter | null {
	if (typeof filter === "string") {
		const predefined = (PREDEFINED_FILTERS as Record<string, AudioFilter>)[filter];
		return predefined ? { ...predefined } : null;
	}
	if (!filter || typeof filter.name !== "string" || typeof filter.ffmpegFilter !== "string") return null;
	if (!isSafeCustomFilter(filter.ffmpegFilter)) {
		throw new Error(`Unsafe custom filter expression: ${filter.ffmpegFilter}`);
	}
	return { ...filter };
}

/**
 * Owns per-player `StreamInfo`, FFmpeg single-pass Ogg Opus filtering/seeking, and `filter.*` state.
 */
export class StreamController {
	private readonly b: BusOwner;
	private readonly slots = new Map<string, PlayerStreamSlot>();

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("StreamController");
		this.register();
	}

	public ensure(
		playerId: string,
		opts: { ffmpegPath?: string | null; initialFilters?: (string | AudioFilter)[] } = {},
	): PlayerStreamSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = {
				current: null,
				filters: [],
				ffmpegProcess: null,
				ffmpegPath: opts.ffmpegPath,
			};
			if (opts.initialFilters?.length) {
				for (const f of opts.initialFilters) {
					const resolved = resolveFilterInput(f);
					if (resolved && !slot.filters.some((x) => x.name === resolved.name)) {
						slot.filters.push(resolved);
					}
				}
			}
			this.slots.set(playerId, slot);
		} else if (opts.ffmpegPath !== undefined) {
			slot.ffmpegPath = opts.ffmpegPath;
		}
		return slot;
	}

	public get(playerId: string): PlayerStreamSlot | undefined {
		return this.slots.get(playerId);
	}

	public hasFilters(playerId: string): boolean {
		return (this.slots.get(playerId)?.filters.length ?? 0) > 0;
	}

	public getFilters(playerId: string): AudioFilter[] {
		return (this.slots.get(playerId)?.filters ?? []).map((f) => ({ ...f }));
	}

	public getFilterString(playerId: string): string {
		const filters = this.slots.get(playerId)?.filters ?? [];
		return filters
			.map((f) => f.ffmpegFilter)
			.filter(Boolean)
			.join(",");
	}

	public detach(playerId: string): void {
		this.destroySlotStream(playerId);
		this.slots.delete(playerId);
	}

	public dispose(): void {
		this.b.dispose();
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private killFfmpeg(slot: PlayerStreamSlot): void {
		if (slot.ffmpegProcess) {
			try {
				slot.ffmpegProcess.kill("SIGKILL");
			} catch {}
			slot.ffmpegProcess = null;
		}
	}

	private destroySlotStream(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		this.killFfmpeg(slot);
		if (slot.current) {
			try {
				void slot.current.destroy?.();
			} catch {}
			slot.current = null;
		}
	}

	private async runFfmpeg(
		slot: PlayerStreamSlot,
		streamInfo: StreamInfo,
		filterString: string,
		positionMs: number,
		signal?: AbortSignal,
		options: { pcm?: boolean; initialGain?: number } = {},
	): Promise<StreamInfo> {
		this.killFfmpeg(slot);
		const executable = resolveFfmpegExecutable(slot.ffmpegPath, ffmpegStaticPath);
		const hasSeek = Number.isFinite(positionMs) && positionMs > 0;
		const seekSec = hasSeek ? (positionMs / 1000).toFixed(3) : null;
		const source: Readable | string | null =
			hasSeek ? streamInfo.url || streamInfo.stream || null : streamInfo.stream || streamInfo.url || null;
		if (!source) {
			throw new Error("No source stream or URL available for FFmpeg");
		}

		const pcmMode = Boolean(options.pcm);
		const initialGain = Number.isFinite(options.initialGain) ? Math.max(0, Number(options.initialGain)) : 1;
		const azmqSupported = !pcmMode && probeAzmqSupport(executable);
		let volCtrl: FfmpegVolumeControl | null = null;
		let effectiveFilter = filterString;

		if (!pcmMode && azmqSupported) {
			const port = await allocateLocalPort();
			volCtrl = new FfmpegVolumeControl(port);
			const azmqChain = `azmq=b=tcp\\://127.0.0.1\\:${port},volume@zi_vol=volume=${initialGain.toFixed(4)}`;
			effectiveFilter = effectiveFilter ? `${effectiveFilter},${azmqChain}` : azmqChain;
		} else if (!pcmMode && initialGain !== 1) {
			const staticVol = `volume=volume=${initialGain.toFixed(4)}`;
			effectiveFilter = effectiveFilter ? `${effectiveFilter},${staticVol}` : staticVol;
		}

		const args = ["-hide_banner", "-loglevel", "error"];
		if (typeof source === "string") {
			if (seekSec !== null) args.push("-ss", seekSec);
			args.push("-i", source);
		} else {
			args.push("-i", "pipe:0");
			if (seekSec !== null) args.push("-ss", seekSec);
		}
		if (effectiveFilter) args.push("-af", effectiveFilter);
		if (pcmMode) {
			args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1");
		} else {
			args.push("-c:a", "libopus", "-f", "opus", "-ar", "48000", "-ac", "2", "pipe:1");
		}

		const proc = spawn(executable, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
		slot.ffmpegProcess = proc;
		const output = proc.stdout;
		if (!output) {
			volCtrl?.close();
			throw new Error("FFmpeg stdout unavailable");
		}

		if (typeof source !== "string") {
			source.pipe(proc.stdin!).on("error", () => {});
			proc.stdin?.on("error", () => {});
		} else if (streamInfo.stream && !streamInfo.stream.destroyed) {
			streamInfo.stream.destroy();
		}

		const onAbort = () => {
			volCtrl?.close();
			if (slot.ffmpegProcess === proc) this.killFfmpeg(slot);
			if (!output.destroyed) output.destroy();
		};
		if (signal?.aborted) onAbort();
		else signal?.addEventListener("abort", onAbort, { once: true });

		proc.once("exit", () => {
			volCtrl?.close();
			if (slot.ffmpegProcess === proc) slot.ffmpegProcess = null;
			signal?.removeEventListener("abort", onAbort);
		});

		const prevDestroy = streamInfo.destroy;
		const outType = pcmMode ? StreamType.Raw : StreamType.OggOpus;
		return normalizeStreamInfo(streamInfo.track!, {
			...streamInfo,
			stream: output,
			url: undefined,
			streamType: outType,
			inputType: outType,
			ffmpegManaged: true,
			setVolume:
				pcmMode ? undefined
				: volCtrl ? (gain: number) => volCtrl!.setVolume(gain)
				: () => {
						throw new Error(`FFmpeg binary "${executable}" does not support runtime volume control (azmq filter unavailable)`);
					},
			destroy: () => {
				volCtrl?.close();
				if (slot.ffmpegProcess === proc) this.killFfmpeg(slot);
				if (!output.destroyed) output.destroy();
				void prevDestroy?.();
			},
		});
	}

	private register(): void {
		// Fallback direct HTTP(S) stream if no plugin handled it
		this.b.reg(
			"stream.get",
			async (ctx: ExecContext<PlayFlowState>) => {
				const track = ctx.input?.track as Track | undefined;
				if (!track?.url || !/^https?:\/\//i.test(track.url)) return undefined;
				const stream = await openSafeHttpStream(track.url, ctx.signal);
				return normalizeStreamInfo(track, {
					stream,
					url: track.url,
					streamType: StreamType.Arbitrary,
				});
			},
			{ id: "stream.get:http-fallback", stage: "main", priority: -1000, optional: true },
		);

		// Make the resolved stream the player's current one. This is an explicit flow step (play.start /
		// stream.reposition), NOT an after-handler of `stream.get`: preload, TTS and save also call `stream.get`
		// and must not replace the stream that is playing.
		this.b.reg("stream.commit", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const stream = ctx.input?.stream as StreamInfo | undefined;
			if (!playerId || !stream) return undefined;
			this.ensure(playerId).current = stream;
			this.b.debug(
				`stream committed (player=${playerId}, type=${stream.streamType ?? stream.inputType ?? "arbitrary"}, track="${stream.track?.title ?? ctx.input?.track?.title ?? "unknown"}")`,
			);
			return stream;
		});

		this.b.reg("stream.recreate", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			const slot = this.ensure(playerId);
			const current = ctx.input?.stream ?? slot.current;
			const position = ctx.input?.position ?? 0;
			if (!current?.recreate) return undefined;
			const recreated = await current.recreate(position, ctx.signal);
			if (!recreated) return undefined;
			if (current.stream && current.stream !== recreated && !current.stream.destroyed) {
				current.stream.destroy();
			}
			const updated = normalizeStreamInfo(current.track ?? ctx.input.track!, {
				...current,
				stream: recreated,
				url: undefined,
				streamType: StreamType.Arbitrary,
				inputType: StreamType.Arbitrary,
			});
			slot.current = updated;
			if (ctx.input) {
				ctx.input.stream = updated;
				ctx.input.recreated = true;
			}
			return updated;
		});

		this.b.reg("stream.filter", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			const slot = this.ensure(playerId);
			const streamInfo = ctx.input?.stream ?? slot.current;
			if (!streamInfo || streamInfo.remote || streamInfo.handle) return streamInfo;
			const wantPcm = Boolean(ctx.input?.player?.options?.crossfade?.enabled);
			const filterString = this.getFilterString(playerId);
			const position =
				ctx.input?.recreated ? -1
				: typeof ctx.input?.position === "number" ? ctx.input.position
				: -1;
			if (!filterString && position <= 0 && (!wantPcm || streamInfo.streamType === StreamType.Raw)) {
				this.b.debug(`stream.filter skipped (player=${playerId}, no filters/seek/pcm needed)`);
				return streamInfo;
			}
			const initialGain = typeof ctx.input?.player?.volume === "number" ? ctx.input.player.volume / 100 : 1;
			this.b.debug(
				`stream.filter spawning ffmpeg (player=${playerId}, filters="${filterString || "none"}", seekMs=${position}, pcm=${wantPcm})`,
			);
			const filtered = await this.runFfmpeg(slot, streamInfo, filterString, position, ctx.signal, {
				pcm: wantPcm,
				initialGain,
			});
			slot.current = filtered;
			if (ctx.input) ctx.input.stream = filtered;
			return filtered;
		});

		this.b.reg("stream.destroy", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const had = Boolean(this.slots.get(playerId)?.current);
			this.destroySlotStream(playerId);
			this.b.debug(`stream.destroy (player=${playerId}, hadStream=${had})`);
		});

		this.b.reg("filter.set", (ctx: ExecContext<{ playerId?: string; filters: (string | AudioFilter)[]; position?: number }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return [];
			const slot = this.ensure(playerId);
			const next: AudioFilter[] = [];
			for (const f of ctx.input?.filters ?? []) {
				const resolved = resolveFilterInput(f);
				if (resolved && !next.some((x) => x.name === resolved.name)) next.push(resolved);
			}
			slot.filters = next;
			this.b.emit(playerId, "filter.changed", { filters: this.getFilters(playerId), action: "set" });
			return this.getFilters(playerId);
		});

		this.b.reg("filter.add", (ctx: ExecContext<{ playerId?: string; filter: string | AudioFilter }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return [];
			const slot = this.ensure(playerId);
			const resolved = resolveFilterInput(ctx.input.filter);
			if (resolved && !slot.filters.some((x) => x.name === resolved.name)) {
				slot.filters.push(resolved);
				this.b.emit(playerId, "filter.changed", { filters: this.getFilters(playerId), filter: resolved, action: "add" });
			}
			return this.getFilters(playerId);
		});

		this.b.reg("filter.remove", (ctx: ExecContext<{ playerId?: string; name: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return [];
			const slot = this.ensure(playerId);
			const idx = slot.filters.findIndex((x) => x.name === ctx.input.name);
			if (idx !== -1) {
				const [removed] = slot.filters.splice(idx, 1);
				this.b.emit(playerId, "filter.changed", { filters: this.getFilters(playerId), filter: removed, action: "remove" });
			}
			return this.getFilters(playerId);
		});

		this.b.reg("filter.clear", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return [];
			const slot = this.ensure(playerId);
			if (slot.filters.length > 0) {
				slot.filters = [];
				this.b.emit(playerId, "filter.changed", { filters: [], action: "clear" });
			}
			return [];
		});
	}
}
