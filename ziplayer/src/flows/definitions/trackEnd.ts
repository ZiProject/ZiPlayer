import { isBusExecError } from "../../bus";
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
				.code("track.advance", {
					calls: ["play.start", "next.pick", "idle.begin"],
					run: async (ctx) => {
						let track = ctx.state.track;
						while (track) {
							try {
								await ctx.exec("play.start", { ...ctx.state, track });
								return;
							} catch (error) {
								if (
									isBusExecError(error) &&
									(error.code === "LANE_REPLACED" || error.code === "ABORTED" || error.code === "DISPOSED")
								) {
									return;
								}
								ctx.emit("track.error", { error, track });
								track = await ctx.value("next.pick", { playerId: ctx.state.playerId });
								ctx.state.track = track;
							}
						}
						await ctx.exec("idle.begin", { playerId: ctx.state.playerId });
						ctx.emit("queue.ended");
					},
				}),
	)
	.build();
