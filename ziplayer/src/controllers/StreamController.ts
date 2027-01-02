import { StreamType } from "@discordjs/voice";
import { spawn, type ChildProcess } from "child_process";
import ffmpegStaticPath from "ffmpeg-static";
import type { Readable } from "stream";
import { resolveFfmpegExecutable } from "../audio/ffmpegLimits";
import { openSafeHttpStream } from "../audio/urlSafety";
import type { Bus, ExecContext } from "../bus";
import { normalizeStreamInfo } from "../utils/streaminfo";
import type { AudioFilter, StreamInfo, Track } from "../types";
import type { PlayFlowState } from "./types";
import { LegacyPlayerFilter } from "../structures/LegacyPlayerFilter";
import type { PlayerFilter } from "../structures/PlayerFilter";
export { isSafeCustomFilter } from "../structures/PlayerFilter";

interface PlayerStreamSlot {
	current: StreamInfo | null;
	filter: PlayerFilter;
	ffmpegProcesses: Set<ChildProcess>;
	/** Decoders that must survive track changes (TTS); they end with their own signal, `destroy` or the player. */
	sideProcesses: Set<ChildProcess>;
	ffmpegPath?: string | null;
}

/**
 * Owns per-player `StreamInfo`, FFmpeg single-pass Ogg Opus filtering/seeking, and `filter.*` state.
 */
export class StreamController {
	private readonly slots = new Map<string, PlayerStreamSlot>();

	public constructor(private readonly bus: Bus) {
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
				filter: new LegacyPlayerFilter(this.bus, playerId, opts.initialFilters),
				ffmpegProcesses: new Set(),
				sideProcesses: new Set(),
				ffmpegPath: opts.ffmpegPath,
			};
			this.slots.set(playerId, slot);
		} else if (opts.ffmpegPath !== undefined) {
			slot.ffmpegPath = opts.ffmpegPath;
		}
		return slot;
	}

	public get(playerId: string): PlayerStreamSlot | undefined {
		return this.slots.get(playerId);
	}

	public filter(playerId: string): PlayerFilter {
		return this.ensure(playerId).filter;
	}

	public hasFilters(playerId: string): boolean {
		return (this.slots.get(playerId)?.filter.size ?? 0) > 0;
	}

	public getFilters(playerId: string): AudioFilter[] {
		return this.slots.get(playerId)?.filter.active ?? [];
	}

	public getFilterString(playerId: string): string {
		return this.slots.get(playerId)?.filter.string ?? "";
	}

	public detach(playerId: string): void {
		this.destroySlotStream(playerId);
		const slot = this.slots.get(playerId);
		for (const proc of [...(slot?.sideProcesses ?? [])]) this.killFfmpeg(slot!, proc);
		this.slots.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const slot = this.slots.get(oldId);
		if (!slot) return;
		this.slots.delete(oldId);
		slot.filter.playerId = newId;
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.bus.unregOwner("StreamController");
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private killFfmpeg(slot: PlayerStreamSlot, proc?: ChildProcess): void {
		if (proc) {
			slot.ffmpegProcesses.delete(proc);
			slot.sideProcesses.delete(proc);
			try {
				proc.kill("SIGKILL");
			} catch {}
			return;
		}
		for (const p of [...slot.ffmpegProcesses]) {
			slot.ffmpegProcesses.delete(p);
			try {
				p.kill("SIGKILL");
			} catch {}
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

	/** Decode a stream to 48 kHz stereo s16le PCM (`StreamType.Raw`) without interrupting the active track's FFmpeg process. */
	public async toPcm(playerId: string, streamInfo: StreamInfo, signal?: AbortSignal): Promise<StreamInfo> {
		if (streamInfo.streamType === StreamType.Raw && streamInfo.stream) return streamInfo;
		return this.runFfmpeg(this.ensure(playerId), streamInfo, "", -1, signal, {
			pcm: true,
			keepExisting: true,
			side: true,
		});
	}

	private async runFfmpeg(
		slot: PlayerStreamSlot,
		streamInfo: StreamInfo,
		filterString: string,
		positionMs: number,
		signal?: AbortSignal,
		options: { pcm?: boolean; keepExisting?: boolean; side?: boolean } = {},
	): Promise<StreamInfo> {
		if (!options.keepExisting) this.killFfmpeg(slot);
		const executable = resolveFfmpegExecutable(slot.ffmpegPath, ffmpegStaticPath);
		const hasSeek = Number.isFinite(positionMs) && positionMs > 0;
		const seekSec = hasSeek ? (positionMs / 1000).toFixed(3) : null;
		let source: Readable | null = streamInfo.stream ?? null;
		if (!source && streamInfo.url) {
			source = await openSafeHttpStream(streamInfo.url, signal);
		}
		if (!source) {
			throw new Error("No source stream or URL available for FFmpeg");
		}

		const pcmMode = Boolean(options.pcm);
		// Volume is not applied here: the output is handed to createAudioResource with inlineVolume (a second ffmpeg), which
		// keeps volume changes immediate. Putting a gain inside this process would only be heard after everything already
		// encoded in the pipes (several seconds) has played.
		const effectiveFilter = filterString;

		const args = ["-hide_banner", "-loglevel", "error", "-i", "pipe:0"];
		if (seekSec !== null) args.push("-ss", seekSec);
		if (effectiveFilter) args.push("-af", effectiveFilter);
		if (pcmMode) {
			args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1");
		} else {
			args.push("-c:a", "libopus", "-f", "opus", "-ar", "48000", "-ac", "2", "pipe:1");
		}

		const proc = spawn(executable, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
		const tracked = options.side ? slot.sideProcesses : slot.ffmpegProcesses;
		tracked.add(proc);
		const output = proc.stdout;
		if (!output) throw new Error("FFmpeg stdout unavailable");

		// A missing/non-executable binary (ENOENT, EACCES) is reported as an 'error' event of the child process; without a
		// listener it becomes an uncaught exception that takes the whole process down.
		output.on("error", () => {});
		proc.once("error", (error) => {
			tracked.delete(proc);
			if (!output.destroyed) output.destroy(error);
			this.bus.logLine("warn", "[StreamController] " + `ffmpeg failed to start (${executable}): ${error.message}`);
		});

		// pipe() does not forward source errors: fail the output (so the player reports it) and stop ffmpeg.
		const onSourceError = (error: Error) => {
			if (!output.destroyed) output.destroy(error);
			this.killFfmpeg(slot, proc);
		};
		proc.stdin?.on("error", () => {});
		if (source.errored) onSourceError(source.errored);
		else {
			source.once("error", onSourceError);
			source.pipe(proc.stdin!);
		}

		const onAbort = () => {
			this.killFfmpeg(slot, proc);
			if (!output.destroyed) output.destroy();
		};
		if (signal?.aborted) onAbort();
		else signal?.addEventListener("abort", onAbort, { once: true });

		proc.once("exit", () => {
			tracked.delete(proc);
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
			destroy: () => {
				this.killFfmpeg(slot, proc);
				if (!output.destroyed) output.destroy();
				void prevDestroy?.();
			},
		});
	}

	private register(): void {
		this.bus.on("player.created", (payload: any, meta) => {
			if (!meta.playerId) return;
			this.ensure(meta.playerId, {
				ffmpegPath: payload?.options?.ffmpegPath,
				initialFilters: payload?.options?.filters,
			});
		});

		// Fallback direct HTTP(S) stream if no plugin handled it
		this.bus.register(
			"StreamController",
			"stream.get",
			async (ctx: ExecContext<PlayFlowState>) => {
				const track = ctx.input?.track as Track | undefined;
				if (!track?.url || !/^https?:\/\//i.test(track.url)) return undefined;
				const stream = await openSafeHttpStream(track.url, ctx.signal);
				if (ctx.signal?.aborted) {
					if (!stream.destroyed) stream.destroy();
					return undefined;
				}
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
		this.bus.register("StreamController", "stream.commit", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const stream = ctx.input?.stream as StreamInfo | undefined;
			if (!playerId || !stream) return undefined;
			this.ensure(playerId).current = stream;
			this.bus.logLine(
				"debug",
				"[StreamController] " +
					`stream committed (player=${playerId}, type=${stream.streamType ?? stream.inputType ?? "arbitrary"}, track="${stream.track?.title ?? ctx.input?.track?.title ?? "unknown"}")`,
			);
			return stream;
		});

		this.bus.register("StreamController", "stream.recreate", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			const slot = this.ensure(playerId);
			const current = ctx.input?.stream ?? slot.current;
			const position = ctx.input?.position ?? 0;
			if (!current?.recreate) return undefined;
			const recreated = await current.recreate(position, ctx.signal);
			if (ctx.signal?.aborted) {
				if (recreated && !recreated.destroyed) recreated.destroy();
				return undefined;
			}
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

		this.bus.register("StreamController", "stream.filter", async (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return undefined;
			const slot = this.ensure(playerId);
			const streamInfo = ctx.input?.stream ?? slot.current;
			if (!streamInfo || streamInfo.remote || streamInfo.handle) return streamInfo;
			const wantPcm = Boolean(
				ctx.input?.player?.options?.crossfade?.enabled || ctx.input?.player?.options?.tts?.mode === "priority",
			);
			const filterString = this.getFilterString(playerId);
			const position =
				ctx.input?.recreated ? -1
				: typeof ctx.input?.position === "number" ? ctx.input.position
				: -1;
			if (!filterString && position <= 0 && (!wantPcm || streamInfo.streamType === StreamType.Raw)) {
				this.bus.logLine(
					"debug",
					"[StreamController] " + `stream.filter skipped (player=${playerId}, no filters/seek/pcm needed)`,
				);
				return streamInfo;
			}
			this.bus.logLine(
				"debug",
				"[StreamController] " +
					`stream.filter spawning ffmpeg (player=${playerId}, filters="${filterString || "none"}", seekMs=${position}, pcm=${wantPcm})`,
			);
			const filtered = await this.runFfmpeg(slot, streamInfo, filterString, position, ctx.signal, {
				pcm: wantPcm,
				keepExisting: Boolean(ctx.input?.crossfade),
			});
			slot.current = filtered;
			if (ctx.input) ctx.input.stream = filtered;
			return filtered;
		});

		// Hand the current stream over to the caller without closing it (it is still being faded out).
		this.bus.register("StreamController", "stream.detach", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const slot = playerId ? this.slots.get(playerId) : undefined;
			const current = slot?.current;
			if (!slot || !current) return () => {};
			slot.current = null;
			return () => {
				try {
					void current.destroy?.();
				} catch {}
			};
		});

		this.bus.register("StreamController", "stream.destroy", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const had = Boolean(this.slots.get(playerId)?.current);
			this.destroySlotStream(playerId);
			this.bus.logLine("debug", "[StreamController] " + `stream.destroy (player=${playerId}, hadStream=${had})`);
		});

		this.bus.register("StreamController", "filter.get", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			return playerId ? this.getFilters(playerId) : [];
		});

		this.bus.register(
			"StreamController",
			"filter.set",
			(ctx: ExecContext<{ playerId?: string; filters: (string | AudioFilter)[]; position?: number }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				return playerId ? this.filter(playerId).setNow(ctx.input?.filters ?? []) : [];
			},
		);

		this.bus.register(
			"StreamController",
			"filter.add",
			(ctx: ExecContext<{ playerId?: string; filter: string | AudioFilter }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				return playerId ? this.filter(playerId).addNow(ctx.input.filter) : [];
			},
		);

		this.bus.register("StreamController", "filter.remove", (ctx: ExecContext<{ playerId?: string; name: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			return playerId ? this.filter(playerId).removeNow(ctx.input.name) : [];
		});

		this.bus.register("StreamController", "filter.clear", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			return playerId ? this.filter(playerId).clearNow() : [];
		});
	}
}
