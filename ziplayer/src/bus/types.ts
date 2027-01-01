/** Who put a message on the bus (a controller / extension / user label). */
export type BusSource = string;

/** How `bus.exec` runs the handlers registered for a name. */
export type ExecMode = "series" | "parallel" | "first";

/** Handlers run `before` -> `main` -> `after`; inside a stage by priority (high first), then registration order. */
export type Stage = "before" | "main" | "after";

/**
 * Lane: at most one run per `key` (and per player) at a time.
 * - `replace`: abort the running one and start the new one right away.
 * - `queue`:   wait for the running one to settle.
 * - `reject`:  fail the new run while another is running.
 */
export type LanePolicy = "replace" | "queue" | "reject";
export interface LaneSpec {
	key: string;
	policy: LanePolicy;
}

export type LogLevel = "debug" | "warn" | "error";
export type LogFn = (level: LogLevel, message: string, meta?: Record<string, unknown>) => void;

export interface RegOptions<I = any> {
	/** Higher runs first inside a stage. Default 0. */
	priority?: number;
	stage?: Stage;
	/** Failure is logged and the chain continues (the handler contributes `undefined`). Default false. */
	optional?: boolean;
	/** Stable id (shown in logs / trace / inspect). Default `<owner>:<name>#<n>`. */
	id?: string;
	/** Unregister after the first run. */
	once?: boolean;
	/** Skip the handler when this returns false. */
	when?: (ctx: ExecContext<I>) => boolean;
	/** Limit for this handler alone (0 = none). */
	timeoutMs?: number;
}

export interface ExecOptions {
	/** Player this run belongs to (passed to handlers as `ctx.playerId`, used for lane scoping and listeners). */
	playerId?: string;
	mode?: ExecMode;
	/** Limit for the whole run (0 = none). Default: per-name default, then the bus default (`extractorTimeout`). */
	timeoutMs?: number;
	signal?: AbortSignal;
	lane?: LaneSpec;
	source?: BusSource;
	/** @internal trace parent (seq of the handler that started this run). */
	parent?: number;
}

/** Defaults applied to every `exec` of a name (explicit `ExecOptions` win). */
export interface NameDefaults {
	timeoutMs?: number;
	/** Slow-handler log threshold for this name (0 = never log). */
	slowMs?: number;
	mode?: ExecMode;
	lane?: LaneSpec;
}

export type TryResult<R> = { ok: true; values: R[]; value: R | undefined } | { ok: false; error: Error };

export interface ExecContext<I = any> {
	readonly playerId: string | undefined;
	readonly name: string;
	/** Shared by every handler of this run; assign to change what later handlers see. */
	input: I;
	/** Return values collected so far, in run order. */
	readonly results: readonly unknown[];
	/** Scratch bag shared by every handler of this run. */
	readonly data: Record<string, unknown>;
	/** Aborted on timeout, lane replacement, caller abort or a failing handler of a parallel stage. */
	readonly signal: AbortSignal;
	readonly source: BusSource;
	readonly seq: number;
	readonly handler: { readonly id: string; readonly owner: string; readonly stage: Stage };
	/** Stop the chain after this handler (later stages / handlers do not run). Not an error. */
	stop(): void;
	/** Child run: inherits `playerId` and `signal`, source = this handler's owner. Rejects if the child fails. */
	exec<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<R[]>;
	/** Like `exec` but never rejects. */
	try<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<TryResult<R>>;
	/** Like `exec`, resolves the last value from `before`/`main` that is not `undefined` (`after` handlers are excluded). */
	value<R = any>(name: string, input?: unknown, opts?: ExecOptions): Promise<R | undefined>;
}

export type Handler<I = any, R = any> = (ctx: ExecContext<I>) => R | Promise<R>;

export interface EventMeta {
	readonly seq: number;
	readonly type: string;
	readonly playerId: string;
	readonly source: BusSource;
	readonly ts: number;
}
export type Listener<P = any> = (payload: P, meta: EventMeta) => void | Promise<void>;
export interface ListenOptions {
	/** Only events of this player. */
	playerId?: string;
	once?: boolean;
}

export type TraceKind = "event" | "exec" | "handler";
export type TraceStatus = "ok" | "error" | "timeout" | "aborted" | "replaced" | "stopped" | "skipped";
export interface TraceRecord {
	readonly seq: number;
	readonly parent?: number;
	readonly kind: TraceKind;
	readonly name: string;
	readonly playerId?: string;
	readonly source: BusSource;
	readonly handlerId?: string;
	readonly owner?: string;
	readonly stage?: Stage;
	readonly startedAt: number;
	readonly durationMs: number;
	readonly status: TraceStatus;
	readonly error?: string;
}
export interface TraceFilter {
	kind?: TraceKind;
	name?: string;
	playerId?: string;
	status?: TraceStatus;
	/** Keep only the last N matches. */
	limit?: number;
}

export interface HandlerInfo {
	readonly id: string;
	readonly owner: string;
	readonly stage: Stage;
	readonly priority: number;
	readonly optional: boolean;
	readonly order: number;
}
export interface InspectResult {
	readonly name: string;
	readonly defaults: NameDefaults;
	/** In the order a `series` run would execute them. */
	readonly handlers: readonly HandlerInfo[];
	readonly meta?: unknown;
}

export interface BusOptions {
	/** Limit of one `exec` when nothing else says otherwise (0 = none). Default 50 000 ms (the Player's `extractorTimeout`). */
	defaultTimeoutMs?: number;
	/** Handlers slower than this are logged (0 = never). Default 2000 ms. */
	slowMs?: number;
	/** Size of the trace ring buffer. Default 500, 0 disables. */
	traceLimit?: number;
	log?: LogFn;
}
