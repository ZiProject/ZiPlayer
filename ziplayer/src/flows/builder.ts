import type { LaneSpec } from "../bus/types";
import type {
	Branch,
	CodeNode,
	CodeOptions,
	EmitNode,
	ExecNode,
	FlowDef,
	FlowState,
	IfNode,
	Node,
	ParNode,
	ParOptions,
	StepOptions,
} from "./types";

/** Standalone node factories (for `patch`): `f.insertAfter("stream.get", exec("my.scan"))`. */
export function exec(name: string, opts: StepOptions = {}): ExecNode {
	return { kind: "exec", id: opts.id ?? name, name, opts };
}
export function code(id: string, opts: CodeOptions): CodeNode {
	return { kind: "code", id, opts };
}
export function emit(
	event: string,
	payload?: (s: FlowState) => unknown,
	opts: { id?: string; when?: (s: FlowState) => boolean } = {},
): EmitNode {
	return { kind: "emit", id: opts.id ?? `emit:${event}`, event, payload, when: opts.when };
}

/** Builds a list of nodes; used for the flow itself, for `par` branches and for `if` blocks. */
export class NodeListBuilder<Self> {
	protected readonly nodes: Node[] = [];

	protected add(node: Node): Self {
		this.nodes.push(node);
		return this as unknown as Self;
	}

	public exec(name: string, opts: StepOptions = {}): Self {
		return this.add(exec(name, opts));
	}

	public code(id: string, opts: CodeOptions): Self {
		return this.add(code(id, opts));
	}

	public emit(
		event: string,
		payload?: (s: FlowState) => unknown,
		opts?: { id?: string; when?: (s: FlowState) => boolean },
	): Self {
		return this.add(emit(event, payload, opts));
	}

	public if(
		pred: (s: FlowState) => boolean,
		then: (b: BranchBuilder) => BranchBuilder,
		otherwise?: (b: BranchBuilder) => BranchBuilder,
		id?: string,
	): Self {
		const node: IfNode = {
			kind: "if",
			id: id ?? `if#${this.nodes.length}`,
			pred,
			then: then(new BranchBuilder()).toNodes(),
			else: otherwise ? otherwise(new BranchBuilder()).toNodes() : [],
		};
		return this.add(node);
	}

	/** Parallel group. `branches` maps branch id -> builder. */
	public par(id: string, branches: Record<string, (b: BranchBuilder) => BranchBuilder>, opts: ParOptions = {}): Self {
		const list: Branch[] = Object.entries(branches).map(([branchId, build]) => ({
			id: branchId,
			nodes: build(new BranchBuilder()).toNodes(),
		}));
		const node: ParNode = { kind: "par", id, branches: list, opts };
		return this.add(node);
	}

	public toNodes(): Node[] {
		return this.nodes.slice();
	}
}

export class BranchBuilder extends NodeListBuilder<BranchBuilder> {}

export class FlowBuilder extends NodeListBuilder<FlowBuilder> {
	private laneSpec?: LaneSpec;
	private timeout?: number;

	public constructor(private readonly flowName: string) {
		super();
	}

	public lane(spec: LaneSpec): this {
		this.laneSpec = spec;
		return this;
	}

	/** Limit of the whole flow (0 = none). */
	public timeoutMs(ms: number): this {
		this.timeout = ms;
		return this;
	}

	public build(): FlowDef {
		const def: FlowDef = { name: this.flowName, lane: this.laneSpec, timeoutMs: this.timeout, nodes: this.toNodes() };
		validateFlow(def);
		return def;
	}
}

export function flow(name: string): FlowBuilder {
	return new FlowBuilder(name);
}

/** Every step / group / if / emit id must be unique inside a flow; branch ids unique inside their group. */
export function validateFlow(def: FlowDef): void {
	const seen = new Set<string>();
	const visit = (nodes: readonly Node[]) => {
		for (const node of nodes) {
			if (seen.has(node.id))
				throw new Error(`flow "${def.name}": duplicate step id "${node.id}" (give one of them an explicit id)`);
			seen.add(node.id);
			if (node.kind === "exec" && node.name === def.name) {
				throw new Error(
					`flow "${def.name}": step "${node.id}" executes "${node.name}", which is the flow itself (flows and steps share one name space)`,
				);
			}
			if (node.kind === "par") {
				const branchIds = new Set<string>();
				for (const branch of node.branches) {
					if (branchIds.has(branch.id))
						throw new Error(`flow "${def.name}": duplicate branch "${branch.id}" in group "${node.id}"`);
					branchIds.add(branch.id);
					visit(branch.nodes);
				}
				for (const id of node.opts.required ?? []) {
					if (!branchIds.has(id)) throw new Error(`flow "${def.name}": group "${node.id}" requires unknown branch "${id}"`);
				}
			} else if (node.kind === "if") {
				visit(node.then);
				visit(node.else);
			}
		}
	};
	visit(def.nodes);
}
