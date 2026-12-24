import { flow } from "../builder";
import type { FlowDef } from "../types";

export const playStartFlow: FlowDef = flow("play.start")
	.lane({ key: "play", policy: "replace" })
	.exec("session.begin", { optional: true })
	.exec("idle.cancel", { optional: true })
	.exec("track.load", { timeoutMs: 10_000 })
	.par(
		"playback",
		{
			main: (b) =>
				b
					.exec("stream.get", {
						mode: "first",
						require: true,
						out: "stream",
						timeoutMs: (s) => s.player?.options?.extractorTimeout,
					})
					.exec("session.validate", { require: true })
					.exec("seek.syncPending", { optional: true })
					.exec("stream.commit")
					.exec("stream.filter", {
						when: (s) =>
							Boolean(s.player?.hasFilters) ||
							Boolean(s.player?.options?.crossfade?.enabled) ||
							(typeof s.position === "number" && s.position > 0),
						out: "stream",
					})
					.exec("resource.create", { require: true, out: "resource" })
					.exec("audio.play", { require: true })
					.exec("fade.in", { optional: true, timeoutMs: 0 })
					.exec("fade.watch", { optional: true, timeoutMs: 0 })
					.exec("recovery.watch", { optional: true }),
			related: (b) =>
				b
					.exec("related.get", { mode: "parallel", out: "related" })
					.exec("queue.addRelated")
					.exec("next.compute", { out: "next" })
					.exec("preload.run", { timeoutMs: 30_000, optional: true }),
		},
		{ required: ["main"], join: "all", timeoutMs: 120_000 },
	)
	.exec("analytics.track", { optional: true })
	.build();
