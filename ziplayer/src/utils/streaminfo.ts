import type { RawStreamInfo, StreamInfo, Track } from "../types";
import type { AudioResource, StreamType } from "@discordjs/voice";
const guardedStreams = new WeakSet<object>();

export function inferStreamType(info: Partial<RawStreamInfo>): StreamType {
    if (info.streamType) return info.streamType;
    if (info.inputType) return info.inputType;
    const t = typeof info.type === "string" ? info.type.toLowerCase() : "";
    if (t === "webm/opus") return "webm/opus" as StreamType;
    if (t === "ogg/opus") return "ogg/opus" as StreamType;
    if (t === "opus") return "opus" as StreamType;
    if (t === "raw") return "raw" as StreamType;
    return "arbitrary" as StreamType;
}

/**
 * A stream may fail while nobody is consuming it yet (e.g. a preloaded track). Without an 'error' listener that would
 * crash the process. Consumers still receive the error through their own listeners / pipeline.
 */
function guardStreamErrors(stream: unknown): void {
	if (!stream || typeof (stream as NodeJS.EventEmitter).on !== "function" || guardedStreams.has(stream as object)) return;
	guardedStreams.add(stream as object);
	(stream as NodeJS.EventEmitter).on("error", () => {});
}

export function normalizeStreamInfo(requestedTrack: Track, info: RawStreamInfo): StreamInfo {
    const streamType = info.streamType ?? info.inputType ?? (info.type as StreamType) ?? inferStreamType(info);
    if (String(streamType).toLowerCase() === "raw" && !info.ffmpegManaged) {
        throw new TypeError("Raw audio input is unsupported; provide encoded audio");
    }
    guardStreamErrors(info.stream);
    const defaultDestroy = () => {
        if (info.stream && !info.stream.destroyed && typeof info.stream.destroy === "function") {
            try {
                info.stream.destroy();
            } catch {}
        }
        if (info.handle && typeof (info.handle as any).destroy === "function") {
            try {
                void (info.handle as any).destroy();
            } catch {}
        }
    };
    const destroy =
        typeof info.destroy === "function" ?
            () => {
                try {
                    void info.destroy!();
                } catch {}
                defaultDestroy();
            }
        :	defaultDestroy;
    return {
        ...info,
        track: info.track ?? requestedTrack,
        streamType,
        inputType: info.inputType ?? streamType,
        type: info.type ?? (streamType as string),
        destroy,
    };
}