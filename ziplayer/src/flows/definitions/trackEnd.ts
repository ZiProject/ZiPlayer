import { isBusExecError } from "../../bus";
import { flow } from "../builder";
import type { FlowDef } from "../types";

const MAX_CONSECUTIVE_ERRORS = 3;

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
					calls: ["play.start", "next.pick", "queue.clearCurrent", "idle.begin"],
					run: async (ctx) => {
						let track = ctx.state.track;
						let failures = 0;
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
								failures++;
								ctx.emit("track.error", { error, track });
								if (failures >= MAX_CONSECUTIVE_ERRORS) {
									await ctx.exec("queue.clearCurrent", { playerId: ctx.state.playerId });
									break;
								}
								track = await ctx.value("next.pick", { playerId: ctx.state.playerId, ignoreLoop: true });
								ctx.state.track = track;
							}
						}
						await ctx.exec("idle.begin", { playerId: ctx.state.playerId });
						ctx.emit("queue.ended");
					},
				}),
	)
	.build();
