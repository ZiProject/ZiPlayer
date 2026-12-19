import { flow } from "../builder";
import type { FlowDef } from "../types";

export const streamRepositionFlow: FlowDef = flow("stream.reposition")
	.lane({ key: "stream", policy: "replace" })
	.exec("stream.destroy", { optional: true })
	.exec("stream.recreate", { out: "stream", optional: true })
	.if(
		(s) => !s.stream,
		(b) =>
			b.exec("stream.get", {
				mode: "first",
				require: true,
				out: "stream",
				timeoutMs: (s) => s.player?.options?.extractorTimeout,
			}),
	)
	.exec("stream.filter", {
		when: (s) => Boolean(s.player?.hasFilters) || (typeof s.position === "number" && s.position > 0),
		out: "stream",
	})
	.exec("resource.create", { require: true, out: "resource" })
	.exec("audio.play", { require: true })
	.exec("fade.in", { in: (s) => ({ ...s, fadeMs: 150 }), optional: true, timeoutMs: 0 })
	.build();
