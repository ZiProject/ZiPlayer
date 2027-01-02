import type { LaneSpec } from "../bus/types";
import { BranchBuilder, validateFlow } from "./builder";
import type { Branch, CodeOptions, FlowDef, Node, ParNode, ParOptions, StepOptions } from "./types";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export type MutableFlow = Mutable<FlowDef> & { nodes: Node[] };

export function cloneNodes(nodes: readonly Node[]): Node[] {
	return nodes.map((node): Node => {
		switch (node.kind) {
			case "exec":
				return { ...node, opts: { ...node.opts } };
			case "code":
				return { ...node, opts: { ...node.opts, calls: node.opts.calls?.slice() } };
			case "emit":
				return { ...node };
			case "if":
				return { ...node, then: cloneNodes(node.then), else: cloneNodes(node.else) };
			case "par":
				return {
					...node,
					opts: { ...node.opts, required: node.opts.required?.slice() },
					branches: node.branches.map((b) => ({ id: b.id, nodes: cloneNodes(b.nodes) })),
				};
		}
	});
}

export function cloneFlow(def: FlowDef): MutableFlow {
	return { name: def.name, lane: def.lane ? { ...def.lane } : undefined, timeoutMs: def.timeoutMs, nodes: cloneNodes(def.nodes) };
}

interface Location {
	list: Node[];
	index: number;
}

/**
 * Edit operations for `manager.flows.patch(name, f => ...)`. Ids are step ids (default: the exec name), group ids,
 * `if`/`emit` ids. A node is searched in the whole flow, so `insertAfter("stream.get", ...)` lands in the branch that
 * contains `stream.get`.
 */
export class FlowPatcher {
	public constructor(private readonly flow: MutableFlow) {}

	public insertAfter(id: string, node: Node | Node[]): this {
		const at = this.locate(id);
		at.list.splice(at.index + 1, 0, ...asArray(node));
		return this;
	}

	public insertBefore(id: string, node: Node | Node[]): this {
		const at = this.locate(id);
		at.list.splice(at.index, 0, ...asArray(node));
		return this;
	}

	public replace(id: string, node: Node | Node[]): this {
		const at = this.locate(id);
		at.list.splice(at.index, 1, ...asArray(node));
		return this;
	}

	public remove(id: string): this {
		const at = this.locate(id);
		at.list.splice(at.index, 1);
		return this;
	}

	/** Merge options into an exec step, a code step, or a parallel group (by id). */
	public configure(id: string, opts: Partial<StepOptions> | Partial<CodeOptions> | Partial<ParOptions>): this {
		const at = this.locate(id);
		const node = at.list[at.index];
		switch (node.kind) {
			case "exec":
				at.list[at.index] = { ...node, opts: { ...node.opts, ...(opts as Partial<StepOptions>) } };
				break;
			case "code":
				at.list[at.index] = { ...node, opts: { ...node.opts, ...(opts as Partial<CodeOptions>) } };
				break;
			case "par": {
				const merged = { ...node.opts, ...(opts as Partial<ParOptions>) };
				for (const branchId of merged.required ?? []) {
					if (!node.branches.some((b) => b.id === branchId)) {
						throw new Error(`flow "${this.flow.name}": group "${id}" requires unknown branch "${branchId}"`);
					}
				}
				at.list[at.index] = { ...node, opts: merged };
				break;
			}
			default:
				throw new Error(`flow "${this.flow.name}": step "${id}" (${node.kind}) cannot be configured`);
		}
		return this;
	}

	/** Change the flow itself. */
	public configureFlow(opts: { lane?: LaneSpec | null; timeoutMs?: number }): this {
		if (opts.lane !== undefined) this.flow.lane = opts.lane ?? undefined;
		if (opts.timeoutMs !== undefined) this.flow.timeoutMs = opts.timeoutMs;
		return this;
	}

	/** Add a parallel branch to a group. `required: true` makes its failure fail the flow (default: optional). */
	public addBranch(
		groupId: string,
		branchId: string,
		build: (b: BranchBuilder) => BranchBuilder,
		opts: { required?: boolean; optional?: boolean } = {},
	): this {
		const group = this.group(groupId);
		if (group.branches.some((b) => b.id === branchId)) {
			throw new Error(`flow "${this.flow.name}": group "${groupId}" already has a branch "${branchId}"`);
		}
		group.branches.push({ id: branchId, nodes: build(new BranchBuilder()).toNodes() });
		if (opts.required && !opts.optional) group.opts.required = [...(group.opts.required ?? []), branchId];
		return this;
	}

	public removeBranch(groupId: string, branchId: string): this {
		const group = this.group(groupId);
		const index = group.branches.findIndex((b) => b.id === branchId);
		if (index < 0)
			throw new Error(
				`flow "${this.flow.name}": group "${groupId}" has no branch "${branchId}" (known: ${group.branches.map((b) => b.id).join(", ")})`,
			);
		group.branches.splice(index, 1);
		if (group.opts.required) group.opts.required = group.opts.required.filter((id) => id !== branchId);
		return this;
	}

	private group(id: string): Mutable<ParNode> & { branches: Branch[]; opts: ParOptions } {
		const at = this.locate(id);
		const node = at.list[at.index];
		if (node.kind !== "par") throw new Error(`flow "${this.flow.name}": "${id}" is a ${node.kind} step, not a parallel group`);
		return node as Mutable<ParNode> & { branches: Branch[]; opts: ParOptions };
	}

	private locate(id: string): Location {
		const found = find(this.flow.nodes, id);
		if (!found) throw new Error(`flow "${this.flow.name}": no step "${id}" (known: ${collectIds(this.flow.nodes).join(", ")})`);
		return found;
	}
}

function find(nodes: Node[], id: string): Location | undefined {
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (node.id === id) return { list: nodes, index };
		if (node.kind === "par") {
			for (const branch of node.branches) {
				const hit = find(branch.nodes, id);
				if (hit) return hit;
			}
		} else if (node.kind === "if") {
			const hit = find(node.then, id) ?? find(node.else, id);
			if (hit) return hit;
		}
	}
	return undefined;
}

export function collectIds(nodes: readonly Node[]): string[] {
	const ids: string[] = [];
	for (const node of nodes) {
		ids.push(node.id);
		if (node.kind === "par") for (const b of node.branches) ids.push(...collectIds(b.nodes));
		else if (node.kind === "if") ids.push(...collectIds(node.then), ...collectIds(node.else));
	}
	return ids;
}

const asArray = (node: Node | Node[]): Node[] => (Array.isArray(node) ? node : [node]);

/** Apply patches to a copy of `base` and validate the result. */
export function applyPatches(base: FlowDef, patches: ReadonlyArray<(f: FlowPatcher) => void>): FlowDef {
	const copy = cloneFlow(base);
	const patcher = new FlowPatcher(copy);
	for (const patch of patches) patch(patcher);
	validateFlow(copy);
	return copy;
}
