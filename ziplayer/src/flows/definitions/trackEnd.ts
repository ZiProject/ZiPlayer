import { flow } from "../builder";
import type { FlowDef } from "../types";

export const trackEndFlow: FlowDef = flow("track.end")
	.exec("session.validate", { require: true, out: "valid" })
	// a stale end (the session changed after the AudioPlayer went idle: skip, seek, replace) must not advance the queue
	.if(
		(s) => s.valid !== false,
		(b) =>
			b
				.exec("stream.destroy", { optional: true })
				.exec("next.pick", { out: "track" })
				.if(
					(s) => Boolean(s.track),
					(b2) => b2.exec("play.start"),
					(b2) => b2.exec("idle.begin").emit("queue.ended"),
				),
	)
	.build();
