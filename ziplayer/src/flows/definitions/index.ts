import type { FlowRegistry } from "../registry";
import type { FlowDef } from "../types";
import { connConnectFlow } from "./connConnect";
import { filterApplyFlow } from "./filterApply";
import { playerDestroyFlow } from "./playerDestroy";
import { playNextFlow } from "./playNext";
import { playRelatedFlow } from "./playRelated";
import { playRequestFlow } from "./playRequest";
import { seekFlow } from "./seek";
import { playStartFlow } from "./playStart";
import { streamRepositionFlow } from "./streamReposition";
import { trackEndFlow } from "./trackEnd";

export const DEFAULT_FLOWS: FlowDef[] = [
	playRequestFlow,
	playNextFlow,
	playRelatedFlow,
	playStartFlow,
	trackEndFlow,
	streamRepositionFlow,
	seekFlow,
	filterApplyFlow,
	connConnectFlow,
	playerDestroyFlow,
];

export function registerDefaultFlows(registry: FlowRegistry): string[] {
	for (const def of DEFAULT_FLOWS) {
		registry.define(def);
	}
	return DEFAULT_FLOWS.map((d) => d.name);
}

export {
	connConnectFlow,
	filterApplyFlow,
	seekFlow,
	playerDestroyFlow,
	playNextFlow,
	playRelatedFlow,
	playRequestFlow,
	playStartFlow,
	streamRepositionFlow,
	trackEndFlow,
};
