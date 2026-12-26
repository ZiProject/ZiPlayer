import { flow } from "../builder";
import type { FlowDef } from "../types";

export const connConnectFlow: FlowDef = flow("conn.connect")
	.exec("conn.create", { mode: "first", require: true, out: "connection" })
	.exec("conn.subscribe", { require: true })
	.exec("presence.watch", { optional: true })
	.build();
