import { flow } from "../builder";
import type { FlowDef } from "../types";

export const trackEndFlow: FlowDef = flow("track.end")
	.exec("session.validate", { require: true })
	.exec("stream.destroy", { optional: true })
	.exec("next.pick", { out: "track" })
	.if(
		(s) => Boolean(s.track),
		(b) => b.exec("play.start"),
		(b) => b.exec("idle.begin").emit("queue.ended"),
	)
	.build();
