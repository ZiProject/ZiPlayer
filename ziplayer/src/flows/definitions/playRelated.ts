import { flow } from "../builder";
import type { FlowDef } from "../types";

export const playRelatedFlow: FlowDef = flow("play.related")
	.lane({ key: "related", policy: "replace" })
	.exec("related.get", { mode: "parallel", out: "related" })
	.exec("queue.addRelated")
	.exec("next.compute", { out: "next" })
	.exec("preload.run", { timeoutMs: 30_000, optional: true })
	.build();
