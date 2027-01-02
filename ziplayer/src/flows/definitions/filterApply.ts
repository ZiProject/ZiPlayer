import { flow } from "../builder";
import type { FlowDef } from "../types";

const signature = (filters: Array<{ name: string }> | undefined) => (filters ?? []).map((f) => f.name).join("|");

/**
 * Filter path of a player: change the filter set, then, when audio is playing and the set really changed, rebuild the
 * stream at the current position so the new filters are heard (our ffmpeg stage -> Ogg Opus -> inlineVolume).
 *
 * Input: `{ playerId, player, action: "add" | "remove" | "set" | "clear", filter? | name? | filters?, reposition? }`
 * Output state: `{ before, filters, changed, repositioned }`.
 */
export const filterApplyFlow: FlowDef = flow("filter.apply")
	// serialize filter changes: every change finishes (including its reposition) before the next one starts
	.lane({ key: "filter", policy: "queue" })
	.exec("filter.get", { out: "before" })
	.exec("filter.set", {
		when: (s) => s.action === "set",
		in: (s) => ({ playerId: s.playerId, filters: s.filters ?? [] }),
		out: "filters",
	})
	.exec("filter.add", {
		when: (s) => s.action === "add",
		in: (s) => ({ playerId: s.playerId, filter: s.filter }),
		out: "filters",
	})
	.exec("filter.remove", {
		when: (s) => s.action === "remove",
		in: (s) => ({ playerId: s.playerId, name: s.name }),
		out: "filters",
	})
	.exec("filter.clear", { when: (s) => s.action === "clear", in: (s) => ({ playerId: s.playerId }), out: "filters" })
	.code("filter.diff", {
		run: (ctx) => {
			ctx.state.changed = signature(ctx.state.before) !== signature(ctx.state.filters);
		},
	})
	.if(
		(s) => Boolean(s.changed) && s.reposition !== false,
		(b) =>
			b.exec("playback.position", { out: "at" }).if(
				(s) => Boolean(s.at?.active) && Boolean(s.at?.track) && !s.at.track.isLive,
				(b2) =>
					b2
						.exec("stream.reposition", {
							in: (s) => ({
								playerId: s.playerId,
								player: s.player,
								track: s.at.track,
								position: s.at.position,
								reason: "filter",
							}),
							out: "repositioned",
						})
						.emit("filter.applied", (s) => ({ filters: s.filters, position: s.at.position })),
			),
	)
	.build();
