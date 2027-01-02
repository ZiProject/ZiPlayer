import { flow } from "../builder";
import type { FlowDef } from "../types";

const isImmediateTtsRequest = (s: any): boolean => {
	if (s.player?.options?.tts?.interrupt === false) return false;
	if (s.playlist) return false;
	const tracks =
		Array.isArray(s.tracks) && s.tracks.length > 0 ? s.tracks
		: s.track ? [s.track]
		: [];
	if (tracks.length !== 1) return false;
	const t = tracks[0];
	return Boolean(
		t?.source?.toLowerCase() === "tts" ||
		t?.id?.toLowerCase().startsWith("tts-") ||
		t?.url?.toLowerCase().startsWith("tts://") ||
		t?.metadata?.tts,
	);
};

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
	.if(
		isImmediateTtsRequest,
		(b) =>
			b
				.if(
					(s) => Boolean(s.options?.voiceChannel),
					(b2) =>
						b2.exec("conn.connect", {
							id: "tts.conn.connect",
							in: (s) => ({ playerId: s.playerId, kind: "discord", channel: s.options.voiceChannel, options: s.options }),
						}),
					undefined,
					"if:tts-voice-channel",
				)
				.exec("tts.enqueue", {
					in: (s) => {
						const t = s.track ?? s.tracks?.[0];
						return {
							playerId: s.playerId,
							track: t,
							text: t?.metadata?.tts?.text ?? t?.title,
						};
					},
				}),
		(b) =>
			b.exec("queue.add", { require: true }).if(
				(s) => Boolean(s.track) || (Array.isArray(s.tracks) && s.tracks.length > 0),
				(b2) =>
					b2
						.emit("queued", (s) => ({ track: s.track, tracks: s.tracks, playlist: s.playlist }))
						.if(
							(s) => Boolean(s.options?.voiceChannel),
							(b3) =>
								b3.exec("conn.connect", {
									in: (s) => ({ playerId: s.playerId, kind: "discord", channel: s.options.voiceChannel, options: s.options }),
								}),
							undefined,
							"if:voice-channel",
						)
						.if(
							(s) => !s.alreadyPlaying,
							(b3) => b3.exec("play.startOrSkip", { id: "play.start" }),
							undefined,
							"if:play-start",
						),
				undefined,
				"if:has-tracks",
			),
		"if:priority-tts",
	)
	.build();
