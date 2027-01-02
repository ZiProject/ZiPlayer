import { flow } from "../builder";
import type { FlowDef } from "../types";

export const streamRepositionFlow: FlowDef = flow("stream.reposition")
	.lane({ key: "stream", policy: "replace" })
	.exec("recovery.disarm", { optional: true })
	// Remote playback (e.g. Lavalink): seek in-place via remote.seek without destroying/recreating the stream.
	.if(
		(s) => s.reason === "seek",
		(b) => b.exec("remote.seek", { optional: true, out: "remoteSeeked" }),
		undefined,
		"if:remote-seek",
	)
	.if(
		(s) => !s.remoteSeeked,
		(bMain) =>
			bMain
				.exec("audio.suppressEnd", { optional: true })
				// Try to recreate the stream at `position` first: it needs the current StreamInfo, which `stream.destroy` would drop.
				.exec("stream.recreate", { out: "stream", optional: true })
				.if(
					(s) => !s.stream,
					(b) =>
						b
							.exec("stream.get", {
								mode: "first",
								require: true,
								out: "stream",
								in: (s) => ({ ...s, usePreload: false }),
								timeoutMs: (s) => s.player?.options?.extractorTimeout,
							})
							.code("stream.ensure", {
								run: (ctx) => {
									if (!ctx.state.stream) throw new Error(`No stream available for "${ctx.state.track?.title ?? "unknown"}"`);
								},
							})
							.exec("session.validate", { require: true })
							// the old stream is only dropped once a replacement exists: a failed fetch leaves playback untouched
							.exec("stream.destroy", { optional: true })
							.exec("stream.commit"),
					undefined,
					"if:stream-get",
				)
				.exec("session.validate", { id: "session.validate:afterGet", require: true })
				.exec("stream.filter", {
					// a recreated stream is already at `position`: seeking again in ffmpeg would skip twice
					when: (s) =>
						Boolean(s.player?.hasFilters) ||
						Boolean(s.player?.options?.crossfade?.enabled) ||
						s.player?.options?.tts?.mode === "priority" ||
						(typeof s.position === "number" && s.position > 0 && !s.recreated),
					out: "stream",
				})
				.exec("resource.create", { require: true, out: "resource" })
				.exec("audio.play", { require: true })
				.exec("fade.in", { in: (s) => ({ ...s, fadeMs: 150 }), optional: true, timeoutMs: 0 })
				.exec("recovery.watch", { optional: true }),
		undefined,
		"if:reposition-local",
	)
	.build();
