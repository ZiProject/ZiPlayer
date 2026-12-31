import { flow } from "../builder";
import type { FlowDef } from "../types";

export const playRequestFlow: FlowDef = flow("play.request")
	.timeoutMs(0)
	.exec("input.normalize", { require: true })
	.if(
		(s) => !s.track && (!Array.isArray(s.tracks) || s.tracks.length === 0),
		(b) =>
			b.exec("search.resolve", {
				mode: "first",
				require: true,
				out: "searchResult",
				timeoutMs: (s) => s.player?.options?.extractorTimeout,
			}),
	)
	.exec("queue.add", { require: true })
	.if(
		(s) => Boolean(s.track) || (Array.isArray(s.tracks) && s.tracks.length > 0),
		(b) =>
			b
				.emit("queued", (s) => ({ track: s.track, tracks: s.tracks, playlist: s.playlist }))
				.if(
					(s) => Boolean(s.options?.voiceChannel),
					(b2) =>
						b2.exec("conn.connect", {
							in: (s) => ({ playerId: s.playerId, kind: "discord", channel: s.options.voiceChannel, options: s.options }),
						}),
					undefined,
					"if:voice-channel",
				)
				.if(
					(s) => !s.alreadyPlaying,
					(b2) => b2.exec("play.startOrSkip", { id: "play.start" }),
					undefined,
					"if:play-start",
				),
		undefined,
		"if:has-tracks",
	)
	.build();
