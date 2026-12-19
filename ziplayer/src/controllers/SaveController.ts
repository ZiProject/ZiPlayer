import { createWriteStream } from "node:fs";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Bus, BusOwner, ExecContext } from "../bus";
import type { SaveOptions, SaveVideoOptions, StreamInfo, Track } from "../types";

function attachDestroyHook(streamInfo: StreamInfo, signal?: AbortSignal): Readable & { destroyStream: () => void } {
	const stream = streamInfo.stream as Readable & { destroyStream: () => void };
	const cleanup = () => {
		try {
			void streamInfo.destroy?.();
		} catch {}
	};
	stream.destroyStream = cleanup;
	if (signal) {
		if (signal.aborted) cleanup();
		else signal.addEventListener("abort", cleanup, { once: true });
	}
	return stream;
}

/**
 * Handles `save.audio` and `save.video` via `stream.get` / `video.get`.
 */
export class SaveController {
	private readonly b: BusOwner;

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("SaveController");
		this.register();
	}

	public dispose(): void {
		this.b.dispose();
	}

	private register(): void {
		this.b.reg("save.audio", async (ctx: ExecContext<{ playerId?: string; track: Track; options?: SaveOptions }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const track = ctx.input?.track;
			const filename = ctx.input?.options?.filename;
			if (!track) throw new Error("save.audio requires track");
			const streamInfo = await ctx.value<StreamInfo>("stream.get", { playerId, track }, { mode: "first" });
			if (!streamInfo?.stream) throw new Error("No stream available for save.audio");
			if (!filename) {
				return attachDestroyHook(streamInfo, ctx.input?.options?.signal ?? ctx.signal);
			}
			try {
				await pipeline(streamInfo.stream, createWriteStream(filename), { signal: ctx.signal });
			} finally {
				void streamInfo.destroy?.();
			}
			return filename;
		});

		this.b.reg("save.video", async (ctx: ExecContext<{ playerId?: string; track: Track; options?: SaveVideoOptions }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			const track = ctx.input?.track;
			const filename = ctx.input?.options?.filename;
			if (!track) throw new Error("save.video requires track");
			const streamInfo =
				(await ctx.value<StreamInfo>("video.get", { playerId, track }, { mode: "first" })) ??
				(await ctx.value<StreamInfo>("stream.get", { playerId, track }, { mode: "first" }));
			if (!streamInfo?.stream) throw new Error("No stream available for save.video");
			if (!filename) {
				return attachDestroyHook(streamInfo, ctx.input?.options?.signal ?? ctx.signal);
			}
			try {
				await pipeline(streamInfo.stream, createWriteStream(filename), { signal: ctx.signal });
			} finally {
				void streamInfo.destroy?.();
			}
			return filename;
		});
	}
}
