import { flow } from "../builder";
import type { FlowDef } from "../types";

/**
 * Seek path of a player: validate against the current track, then rebuild the stream at `position`
 * (`stream.recreate` when the source supports it, otherwise our ffmpeg stage with `-ss`).
 *
 * Input: `{ playerId, player, position }`. Output state: `{ ok, position, track }`.
 */
export const seekFlow: FlowDef = flow("seek")
	// newest seek wins (the inner `stream.reposition` has its own `stream` lane)
	.lane({ key: "seek", policy: "replace" })
	.exec("playback.position", { out: "at" })
	.code("seek.validate", {
		run: (ctx) => {
			const s = ctx.state;
			const track = s.at?.track;
			const position = Number(s.position);
			s.ok = Boolean(track) && !track.isLive && Number.isFinite(position);
			s.track = track ?? null;
			if (!s.ok) {
				s.position = 0;
				return;
			}
			const clamped = Math.max(0, Math.floor(position));
			const maxDuration =
				typeof track.duration === "number" && Number.isFinite(track.duration) && track.duration > 0 ?
					Math.floor(track.duration)
				:	Infinity;
			s.position = Math.min(clamped, maxDuration);
		},
	})
	.if(
		(s) => Boolean(s.ok),
		(b) =>
			b
				.if(
					(s) => Boolean(s.at?.loading),
					(b2) =>
						b2.exec("seek.pending", {
							in: (s) => ({ playerId: s.playerId, sessionId: s.at?.sessionId, position: s.position }),
							out: "ok",
						}),
					undefined,
					"if:seek-loading",
				)
				.if(
					(s) => !s.at?.loading,
					(b2) =>
						b2.exec("stream.reposition", {
							in: (s) => ({ playerId: s.playerId, player: s.player, track: s.track, position: s.position, reason: "seek" }),
						}),
					undefined,
					"if:seek-active",
				)
				.if(
					(s) => Boolean(s.ok),
					(b2) => b2.emit("track.seeked", (s) => ({ track: s.track, position: s.position })),
					undefined,
					"if:seek-emit",
				),
	)
	.build();
