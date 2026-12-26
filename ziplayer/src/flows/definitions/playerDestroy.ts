import { flow } from "../builder";
import type { FlowDef } from "../types";

export const playerDestroyFlow: FlowDef = flow("player.destroy")
	.exec("play.stop", { optional: true })
	.exec("conn.destroy", { optional: true })
	.exec("preload.cancel", { optional: true })
	.exec("extension.detach", { optional: true })
	.emit("destroyed")
	.build();
