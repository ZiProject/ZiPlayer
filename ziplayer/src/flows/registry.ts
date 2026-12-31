import type { Bus } from "../bus/Bus";
import type { ExecOptions } from "../bus/types";
import { validateFlow } from "./builder";
import { applyPatches, FlowPatcher } from "./patch";
import { flowStates, runFlow } from "./runner";
import type { FlowDef, FlowState, Node } from "./types";
import { DEFAULT_FLOWS } from "./definitions";

type PatchFn = (f: FlowPatcher) => void;

interface Entry {
	base: FlowDef;
	patches: Array<{ token: symbol; fn: PatchFn }>;
	effective: FlowDef;
}

/** Owns the flow definitions, their patches and the bus handler that runs them. */
export class FlowRegistry {
	private readonly entries = new Map<string, Entry>();
	private readonly installed = new Map<string, () => void>();
	private readonly bus: Bus;
	public constructor(bus: Bus) {
		this.bus = bus;
		for (const def of DEFAULT_FLOWS) {
			this.define(def);
		}
	}

	/** Register (or replace) a flow. Existing patches are re-applied; if they no longer fit, the definition is rejected. */
	public define(def: FlowDef): this {
		validateFlow(def);
		const previous = this.entries.get(def.name);
		const patches = previous?.patches ?? [];
		const effective = applyPatches(
			def,
			patches.map((p) => p.fn),
		);
		this.entries.set(def.name, { base: def, patches, effective });
		this.install(def.name);
		this.refresh(def.name);
		return this;
	}

	/** The definition a run started now would use (base + patches). Immutable snapshot. */
	public get(name: string): FlowDef | undefined {
		return this.entries.get(name)?.effective;
	}

	public list(): string[] {
		return [...this.entries.keys()];
	}

	/**
	 * Edit a flow. The patch is validated immediately (unknown ids, duplicate ids...) and throws without changing anything.
	 * Runs already in progress keep the snapshot they started with. Returns `unpatch()`.
	 */
	public patch(name: string, fn: PatchFn): () => void {
		const entry = this.mustGet(name);
		const token = Symbol(name);
		const patches = [...entry.patches, { token, fn }];
		entry.effective = applyPatches(
			entry.base,
			patches.map((p) => p.fn),
		);
		entry.patches = patches;
		this.refresh(name);
		return () => {
			const current = this.entries.get(name);
			if (!current || !current.patches.some((p) => p.token === token)) return;
			const rest = current.patches.filter((p) => p.token !== token);
			current.effective = applyPatches(
				current.base,
				rest.map((p) => p.fn),
			);
			current.patches = rest;
			this.refresh(name);
		};
	}

	/** Drop every patch of a flow. */
	public reset(name: string): void {
		const entry = this.mustGet(name);
		entry.patches = [];
		entry.effective = applyPatches(entry.base, []);
		this.refresh(name);
	}

	/** Run a flow and resolve its final state (same as `bus.exec(name)` but returns the state, not the array). */
	public async run(name: string, input?: unknown, options?: ExecOptions): Promise<FlowState> {
		this.mustGet(name);
		// The player is passed to `exec` (handlers see it as ctx.playerId); default it from the input for convenience.
		const playerId =
			options?.playerId ?? (input && typeof input === "object" ? (input as { playerId?: string }).playerId : undefined);
		const values = await this.bus.exec(name, input, { ...options, playerId });
		for (let i = values.length - 1; i >= 0; i--) {
			const value = values[i];
			if (value && typeof value === "object" && flowStates.has(value)) return value as FlowState;
		}
		throw new Error(`flow "${name}" produced no state (a before-handler called ctx.stop()?)`);
	}

	/** Text tree of a flow: lane, timeouts, steps, parallel groups and the handlers currently registered for each exec. */
	public describe(name: string): string {
		const def = this.mustGet(name).effective;
		const lines: string[] = [];
		const lane = def.lane ? ` lane=${def.lane.key}(${def.lane.policy})` : "";
		const timeout = def.timeoutMs !== undefined ? ` timeout=${def.timeoutMs}ms` : "";
		lines.push(`${def.name}${lane}${timeout}`);
		this.describeNodes(def.nodes, "", lines);
		return lines.join("\n");
	}

	private describeNodes(nodes: readonly Node[], prefix: string, lines: string[]): void {
		nodes.forEach((node, i) => {
			const last = i === nodes.length - 1;
			const branch = last ? "└─ " : "├─ ";
			const child = prefix + (last ? "   " : "│  ");
			switch (node.kind) {
				case "exec": {
					const o = node.opts;
					const flags = [
						o.id && o.id !== node.name ? `id=${o.id}` : "",
						o.mode ? `mode=${o.mode}` : "",
						o.timeoutMs !== undefined ? `timeout=${typeof o.timeoutMs === "function" ? "fn" : `${o.timeoutMs}ms`}` : "",
						o.out ? `out=${o.out}` : "",
						o.optional ? "optional" : "",
						o.require ? "require" : "",
						o.when ? "when" : "",
						o.retry ? `retry=${o.retry.times}` : "",
					].filter(Boolean);
					lines.push(
						`${prefix}${branch}${node.name}${flags.length ? `  [${flags.join(" ")}]` : ""}  <- ${this.handlersOf(node.name)}`,
					);
					break;
				}
				case "code": {
					const calls = node.opts.calls?.length ? `  calls: ${node.opts.calls.join(", ")}` : "";
					lines.push(`${prefix}${branch}code ${node.id}${node.opts.optional ? " [optional]" : ""}${calls}`);
					break;
				}
				case "emit":
					lines.push(`${prefix}${branch}emit ${node.event}`);
					break;
				case "if":
					lines.push(`${prefix}${branch}if ${node.id}`);
					lines.push(`${child}├─ then`);
					this.describeNodes(node.then, `${child}│  `, lines);
					if (node.else.length) {
						lines.push(`${child}└─ else`);
						this.describeNodes(node.else, `${child}   `, lines);
					}
					break;
				case "par": {
					const o = node.opts;
					const flags = [
						`join=${o.join ?? "all"}`,
						o.required?.length ? `required=${o.required.join("|")}` : "",
						o.timeoutMs !== undefined ? `timeout=${typeof o.timeoutMs === "function" ? "fn" : `${o.timeoutMs}ms`}` : "",
						o.optional ? "optional" : "",
					].filter(Boolean);
					lines.push(`${prefix}${branch}par ${node.id}  [${flags.join(" ")}]`);
					node.branches.forEach((b, j) => {
						const lastBranch = j === node.branches.length - 1;
						const required = o.required?.includes(b.id) ? " (required)" : "";
						lines.push(`${child}${lastBranch ? "└─ " : "├─ "}branch ${b.id}${required}`);
						this.describeNodes(b.nodes, child + (lastBranch ? "   " : "│  "), lines);
					});
					break;
				}
			}
		});
	}

	private handlersOf(execName: string): string {
		const handlers = this.bus.inspect(execName).handlers;
		if (!handlers.length) return "(no handler)";
		return handlers.map((h) => `${h.owner}${h.stage === "main" ? "" : `:${h.stage}`}${h.optional ? "?" : ""}`).join(", ");
	}

	private mustGet(name: string): Entry {
		const entry = this.entries.get(name);
		if (!entry) throw new Error(`unknown flow "${name}" (known: ${[...this.entries.keys()].join(", ") || "none"})`);
		return entry;
	}

	private install(name: string): void {
		if (this.installed.has(name)) return;
		const owner = this.bus.owner(`flow:${name}`);
		const unreg = owner.reg(
			name,
			async (ctx) => {
				const def = this.get(name); // snapshot for this run: later patches do not affect it
				if (!def) throw new Error(`flow "${name}" was removed while running`);
				return runFlow(this.bus, def, ctx.input, ctx);
			},
			{ id: `flow:${name}`, stage: "main" },
		);
		this.installed.set(name, unreg);
	}

	private refresh(name: string): void {
		const entry = this.entries.get(name);
		if (!entry) return;
		const def = entry.effective;
		// A flow runs many steps, each with its own limit: no limit on the whole flow unless it declares one, and no
		// slow log for the flow handler itself (it would only repeat the logs of its steps).
		this.bus.setDefaults(name, { lane: def.lane, timeoutMs: def.timeoutMs ?? 0, slowMs: 0 });
		this.bus.setMeta(name, { flow: true, patches: entry.patches.length, steps: stepList(def.nodes) });
	}
}

function stepList(nodes: readonly Node[]): string[] {
	const out: string[] = [];
	for (const node of nodes) {
		out.push(node.kind === "exec" ? `${node.id}` : `${node.kind}:${node.id}`);
		if (node.kind === "par") for (const b of node.branches) out.push(...stepList(b.nodes).map((s) => `${node.id}/${b.id}/${s}`));
		else if (node.kind === "if") out.push(...stepList(node.then), ...stepList(node.else));
	}
	return out;
}
