import type { ExecMode, ExecOptions, LaneSpec, TryResult } from "../bus/types";

/** Mutable state shared by every step of one flow run. Steps read it (`in`, `when`) and write it (`out`). */
export type FlowState = Record<string, any>;

export interface RetryOptions {
	times: number;
	backoffMs?: number;
}

export interface StepOptions {
	/** Step id for `patch`. Default: the exec name. Must be unique inside the flow. */
	id?: string;
	mode?: ExecMode;
	/** Limit for this step (0 = none). Default: the exec name's default, then the bus default. */
	timeoutMs?: number | ((s: FlowState) => number | undefined);
	/** Store the last value that is not `undefined` in `state[out]`. */
	out?: string;
	/** Store the whole result array instead of the last value. */
	outAll?: boolean;
	/** Input of the exec. Default: the flow state. */
	in?: (s: FlowState) => unknown;
	/** Skip the step when this returns false. */
	when?: (s: FlowState) => boolean;
	/** A failing step is logged and the flow continues. */
	optional?: boolean;
	/** An empty result array (no handler registered) is an error. */
	require?: boolean;
	retry?: RetryOptions;
}

export interface FlowContext {
	readonly state: FlowState;
	readonly playerId: string | undefined;
	readonly flow: string;
	readonly signal: AbortSignal;
	exec<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<R[]>;
	try<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<TryResult<R>>;
	value<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<R | undefined>;
	emit(type: string, payload?: unknown): void;
}

export interface CodeOptions {
	/** Exec names the code calls; lets `describe`/`inspect` draw the graph. Calling another name logs a warning. */
	calls?: string[];
	run: (ctx: FlowContext) => unknown | Promise<unknown>;
	timeoutMs?: number | ((s: FlowState) => number | undefined);
	optional?: boolean;
	when?: (s: FlowState) => boolean;
}

export interface ParOptions {
	/** Branch ids whose failure fails the flow (and aborts the other branches). Other branches are optional. */
	required?: string[];
	/** `all` (default) waits for every branch; `race` resolves when the first branch succeeds and aborts the rest; `required` resolves when every `required` branch succeeds and lets optional branches finish in the background. */
	join?: "all" | "race" | "required";
	timeoutMs?: number | ((s: FlowState) => number | undefined);
	optional?: boolean;
	when?: (s: FlowState) => boolean;
}

export interface ExecNode {
	readonly kind: "exec";
	readonly id: string;
	readonly name: string;
	readonly opts: StepOptions;
}
export interface CodeNode {
	readonly kind: "code";
	readonly id: string;
	readonly opts: CodeOptions;
}
export interface EmitNode {
	readonly kind: "emit";
	readonly id: string;
	readonly event: string;
	readonly payload?: (s: FlowState) => unknown;
	readonly when?: (s: FlowState) => boolean;
}
export interface IfNode {
	readonly kind: "if";
	readonly id: string;
	readonly pred: (s: FlowState) => boolean;
	readonly then: Node[];
	readonly else: Node[];
}
export interface Branch {
	readonly id: string;
	readonly nodes: Node[];
}
export interface ParNode {
	readonly kind: "par";
	readonly id: string;
	readonly branches: Branch[];
	readonly opts: ParOptions;
}
export type Node = ExecNode | CodeNode | EmitNode | IfNode | ParNode;

export interface FlowDef {
	readonly name: string;
	readonly lane?: LaneSpec;
	readonly timeoutMs?: number;
	readonly nodes: Node[];
}
