import { BusExecError, isBusExecError } from "./errors";
import type {
	BusOptions,
	BusSource,
	EventMeta,
	ExecContext,
	ExecMode,
	ExecOptions,
	Handler,
	HandlerInfo,
	InspectResult,
	LaneSpec,
	ListenOptions,
	Listener,
	LogFn,
	NameDefaults,
	RegOptions,
	Stage,
	TraceFilter,
	TraceRecord,
	TraceStatus,
	TryResult,
} from "./types";

const STAGES: readonly Stage[] = ["before", "main", "after"];
const STAGE_RANK: Record<Stage, number> = { before: 0, main: 1, after: 2 };
const UNKNOWN: BusSource = "unknown";

interface HandlerEntry extends HandlerInfo {
	readonly name: string;
	readonly fn: Handler;
	readonly once: boolean;
	consumed?: boolean;
	readonly when?: (ctx: ExecContext) => boolean;
	readonly timeoutMs?: number;
}

interface ListenerEntry {
	readonly fn: Listener;
	playerId?: string;
	readonly once: boolean;
}

interface LaneState {
	key: string;
	active: AbortController | null;
	queued: Set<AbortController>;
	pending: number;
	tail: Promise<unknown>;
}

interface RunState {
	input: unknown;
	stopped: boolean;
	readonly results: unknown[];
	readonly data: Record<string, unknown>;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Rejects with `signal.reason` as soon as the signal aborts; the late outcome of `promise` is swallowed. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		promise.catch(() => undefined);
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}

/**
 * Event + exec bus.
 *
 * - **event**: `emit` / `on`, fire-and-forget notifications. Listener errors never reach the emitter.
 * - **exec**: `reg(name, fn)` puts a function in a registry under a name; `exec(name, input)` runs every function
 *   registered for that name (ordered by stage, priority, registration time; series, parallel or first) and resolves
 *   an array with their return values.
 */
export class Bus {
	private readonly handlers = new Map<string, HandlerEntry[]>();
	private readonly listeners = new Map<string, Set<ListenerEntry>>();
	private readonly lanes = new Map<string, LaneState>();
	private readonly defaults = new Map<string, NameDefaults>();
	private readonly metas = new Map<string, unknown>();
	private readonly traceListeners = new Set<(record: TraceRecord) => void>();
	private readonly traceBuffer: TraceRecord[] = [];
	private readonly activeRuns = new Map<AbortController, { playerId?: string; execName: string; laneKey?: string }>();
	private readonly nonAfterCounts = new WeakMap<readonly unknown[], number>();
	/** Options of every pending or running exec, so a rekey reaches `ctx.playerId` of in-flight work. */
	private readonly liveOptions = new Set<ExecOptions>();
	private seq = 0;
	private order = 0;
	private disposed = false;
	private defaultTimeoutMs: number;
	private slowMs: number;
	private traceLimit: number;
	private log: LogFn;

	public constructor(options: BusOptions = {}) {
		this.defaultTimeoutMs = options.defaultTimeoutMs ?? 50_000;
		this.slowMs = options.slowMs ?? 2000;
		this.traceLimit = Math.max(0, options.traceLimit ?? 500);
		this.log = options.log ?? (() => undefined);
	}

	/** Change limits / logger after construction (the manager does this once its options are known). */
	public configure(options: BusOptions): void {
		if (options.defaultTimeoutMs !== undefined) this.defaultTimeoutMs = options.defaultTimeoutMs;
		if (options.slowMs !== undefined) this.slowMs = options.slowMs;
		if (options.traceLimit !== undefined) this.traceLimit = Math.max(0, options.traceLimit);
		if (options.log) this.log = options.log;
	}

	// ───────────────────────────── events ─────────────────────────────

	public on<P = any>(type: string, fn: Listener<P>, options: ListenOptions = {}): () => void {
		const entry: ListenerEntry = { fn: fn as Listener, playerId: options.playerId, once: options.once ?? false };
		let set = this.listeners.get(type);
		if (!set) this.listeners.set(type, (set = new Set()));
		set.add(entry);
		return () => void this.listeners.get(type)?.delete(entry);
	}

	/** Notify listeners of `type` (and of `"*"`). Synchronous, never throws, returns the event seq. */
	public emit(playerId: string, type: string, payload?: unknown, source: BusSource = UNKNOWN): number {
		if (this.disposed) return 0;
		const meta: EventMeta = { seq: ++this.seq, type, playerId, source, ts: Date.now() };
		this.record({ seq: meta.seq, kind: "event", name: type, playerId, source, startedAt: meta.ts, durationMs: 0, status: "ok" });
		for (const key of [type, "*"]) {
			const set = this.listeners.get(key);
			if (!set) continue;
			for (const entry of [...set]) {
				if (entry.playerId !== undefined && entry.playerId !== playerId) continue;
				if (entry.once) set.delete(entry);
				try {
					const result = entry.fn(payload, meta);
					if (result && typeof (result as Promise<void>).then === "function") {
						(result as Promise<void>).catch((error) => this.logListenerError(type, error));
					}
				} catch (error) {
					this.logListenerError(type, error);
				}
			}
		}
		return meta.seq;
	}

	// ───────────────────────────── registry ─────────────────────────────

	public reg<I = any, R = any>(name: string, fn: Handler<I, R>, options: RegOptions<I> = {}): () => void {
		return this.register(UNKNOWN, name, fn as Handler, options as RegOptions);
	}

	/** Register a named handler under an owner label used by inspection, logs, and unregOwner. */
	public register(owner: string, name: string, fn: Handler, options: RegOptions = {}): () => void {
		const order = ++this.order;
		const entry: HandlerEntry = {
			id: options.id ?? `${owner}:${name}#${order}`,
			owner,
			name,
			stage: options.stage ?? "main",
			priority: options.priority ?? 0,
			optional: options.optional ?? false,
			order,
			fn,
			once: options.once ?? false,
			when: options.when as HandlerEntry["when"],
			timeoutMs: options.timeoutMs,
		};
		const list = this.handlers.get(name) ?? [];
		list.push(entry);
		list.sort((a, b) => STAGE_RANK[a.stage] - STAGE_RANK[b.stage] || b.priority - a.priority || a.order - b.order);
		this.handlers.set(name, list);
		return () => this.removeHandler(entry);
	}

	/** Remove every handler registered under `owner`. Returns how many were removed. */
	public unregOwner(owner: string): number {
		let removed = 0;
		for (const [name, list] of this.handlers) {
			const kept = list.filter((h) => h.owner !== owner);
			removed += list.length - kept.length;
			if (kept.length) this.handlers.set(name, kept);
			else this.handlers.delete(name);
		}
		return removed;
	}

	public has(name: string): boolean {
		return (this.handlers.get(name)?.length ?? 0) > 0;
	}

	/** Defaults for every exec of `name` (timeout, slow threshold, mode, lane). Pass `undefined` to clear. */
	public setDefaults(name: string, defaults: NameDefaults | undefined): void {
		if (defaults) this.defaults.set(name, { ...defaults });
		else this.defaults.delete(name);
	}

	/** Free-form info shown by `inspect(name)` (flows put their step list here). */
	public setMeta(name: string, meta: unknown): void {
		if (meta === undefined) this.metas.delete(name);
		else this.metas.set(name, meta);
	}

	public inspect(name: string): InspectResult {
		const handlers = (this.handlers.get(name) ?? []).map(({ id, owner, stage, priority, optional, order }): HandlerInfo => ({
			id,
			owner,
			stage,
			priority,
			optional,
			order,
		}));
		return { name, defaults: { ...(this.defaults.get(name) ?? {}) }, handlers, meta: this.metas.get(name) };
	}

	// ───────────────────────────── exec ─────────────────────────────

	public exec<R = any>(name: string, input?: unknown, options: ExecOptions = {}): Promise<R[]> {
		if (this.disposed) return Promise.reject(new BusExecError("DISPOSED", `Bus is disposed (exec ${name})`, { execName: name }));
		if (options.signal?.aborted) {
			const reason = options.signal.reason;
			return Promise.reject(
				isBusExecError(reason) ? reason : (
					new BusExecError("ABORTED", `exec ${name} aborted`, {
						execName: name,
						playerId: options.playerId,
						cause: reason,
					})
				),
			);
		}
		const lane = options.lane ?? this.defaults.get(name)?.lane;
		if (!lane) return this.execute<R>(name, input, options, new AbortController());
		return this.execInLane<R>(lane, name, input, options);
	}

	/** Rekey player-scoped event listeners when a player changes its ID. */
	public rekeyPlayer(oldId: string, newId: string): void {
		for (const set of this.listeners.values()) {
			for (const entry of set) {
				if (entry.playerId === oldId) entry.playerId = newId;
			}
		}
		for (const options of this.liveOptions) {
			if (options.playerId === oldId) options.playerId = newId;
		}
		for (const meta of this.activeRuns.values()) {
			if (meta.playerId === oldId) meta.playerId = newId;
		}
		const prefix = `${oldId}::`;
		for (const [oldKey, laneState] of [...this.lanes.entries()]) {
			if (!oldKey.startsWith(prefix)) continue;
			const newKey = `${newId}::${oldKey.slice(prefix.length)}`;
			laneState.key = newKey;
			this.lanes.delete(oldKey);
			this.lanes.set(newKey, laneState);
		}
	}

	public abortExec(playerId: string, execName: string, reason?: unknown): void {
		const abortReason =
			reason ?? new BusExecError("ABORTED", `exec ${execName} aborted for player ${playerId}`, { execName, playerId });
		for (const [controller, meta] of [...this.activeRuns.entries()]) {
			if (meta.playerId !== playerId || meta.execName !== execName) continue;
			if (!controller.signal.aborted) controller.abort(abortReason);
		}
	}

	public abortPlayer(
		playerId: string,
		reason?: unknown,
		options?: { excludeLanes?: readonly string[]; excludeExecs?: readonly string[] },
	): void {
		const prefix = `${playerId}::`;
		const excludeLanes = options?.excludeLanes?.length ? new Set(options.excludeLanes) : null;
		const excludeExecs = options?.excludeExecs?.length ? new Set(options.excludeExecs) : null;
		const abortReason = reason ?? new BusExecError("ABORTED", `Player ${playerId} destroyed`, { execName: "*", playerId });
		for (const [key, laneState] of this.lanes.entries()) {
			if (!key.startsWith(prefix)) continue;
			if (excludeLanes && excludeLanes.has(key.slice(prefix.length))) continue;
			if (laneState.active && !laneState.active.signal.aborted) {
				laneState.active.abort(abortReason);
			}
			for (const queued of [...laneState.queued]) {
				if (!queued.signal.aborted) queued.abort(abortReason);
			}
		}
		for (const [controller, meta] of [...this.activeRuns.entries()]) {
			if (meta.playerId !== playerId) continue;
			if (meta.laneKey && excludeLanes?.has(meta.laneKey)) continue;
			if (excludeExecs?.has(meta.execName)) continue;
			if (!controller.signal.aborted) controller.abort(abortReason);
		}
	}

	public abortLane(playerId: string, laneKey: string, reason?: unknown): void {
		const key = `${playerId}::${laneKey}`;
		const laneState = this.lanes.get(key);
		if (!laneState) return;
		const abortReason =
			reason ??
			new BusExecError("ABORTED", `Lane "${laneKey}" aborted for player ${playerId}`, {
				execName: "*",
				playerId,
			});
		if (laneState.active && !laneState.active.signal.aborted) {
			laneState.active.abort(abortReason);
		}
		for (const queued of [...laneState.queued]) {
			if (!queued.signal.aborted) queued.abort(abortReason);
		}
	}

	public async try<R = any>(name: string, input?: unknown, options?: ExecOptions): Promise<TryResult<R>> {
		try {
			const values = await this.exec<R>(name, input, options);
			return { ok: true, values, value: this.pickValue(values) };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
		}
	}

	public async value<R = any>(name: string, input?: unknown, options?: ExecOptions): Promise<R | undefined> {
		return this.pickValue(await this.exec<R>(name, input, options));
	}

	public pickValue<R = any>(values: readonly R[]): R | undefined {
		const end = this.nonAfterCounts.get(values) ?? values.length;
		return lastDefined(values, end);
	}

	private execInLane<R>(lane: LaneSpec, name: string, input: unknown, options: ExecOptions): Promise<R[]> {
		const key = `${options.playerId ?? "*"}::${lane.key}`;
		let state = this.lanes.get(key);
		if (!state) this.lanes.set(key, (state = { key, active: null, queued: new Set(), pending: 0, tail: Promise.resolve() }));
		const laneState = state;
		if (laneState.active && lane.policy === "reject") {
			this.log("warn", `[bus:lane] ${name} rejected (lane="${lane.key}" busy)${fmtPlayer(options.playerId)}`);
			return Promise.reject(
				new BusExecError("LANE_BUSY", `Lane "${lane.key}" is busy (exec ${name})`, {
					execName: name,
					playerId: options.playerId,
				}),
			);
		}
		if (laneState.active && lane.policy === "replace") {
			this.log("debug", `[bus:lane] ${name} replacing active run in lane="${lane.key}"${fmtPlayer(options.playerId)}`);
			laneState.active.abort(
				new BusExecError("LANE_REPLACED", `Lane "${lane.key}" replaced by a newer exec ${name}`, {
					execName: name,
					playerId: options.playerId,
				}),
			);
		}
		const start = (controller = new AbortController()) => {
			laneState.active = controller;
			return this.execute<R>(name, input, options, controller, lane.key).finally(() => {
				if (laneState.active === controller) laneState.active = null;
				if (--laneState.pending === 0 && !laneState.active) this.lanes.delete(laneState.key);
			});
		};
		laneState.pending++;
		if (lane.policy === "queue") {
			if (laneState.pending > 1) {
				this.log(
					"debug",
					`[bus:lane] ${name} queued in lane="${lane.key}" pending=${laneState.pending}${fmtPlayer(options.playerId)}`,
				);
			}
			const controller = new AbortController();
			options = { ...options };
			this.liveOptions.add(options);
			laneState.queued.add(controller);
			const external = options.signal;
			const onExternalAbort = () => {
				if (controller.signal.aborted) return;
				const reason = external?.reason;
				controller.abort(
					isBusExecError(reason) ? reason : (
						new BusExecError("ABORTED", `exec ${name} aborted`, {
							execName: name,
							playerId: options.playerId,
							cause: reason,
						})
					),
				);
			};
			if (external) {
				if (external.aborted) onExternalAbort();
				else external.addEventListener("abort", onExternalAbort, { once: true });
			}
			const run = laneState.tail.then(() => {
				laneState.queued.delete(controller);
				external?.removeEventListener("abort", onExternalAbort);
				if (controller.signal.aborted) {
					if (--laneState.pending === 0 && !laneState.active) this.lanes.delete(laneState.key);
					return Promise.reject(this.wrap(controller.signal.reason, name, options.playerId));
				}
				return start(controller);
			});
			laneState.tail = run.catch(() => undefined).finally(() => this.liveOptions.delete(options));
			return raceAbort(run, controller.signal);
		}
		return start();
	}

	private async execute<R>(
		name: string,
		input: unknown,
		options: ExecOptions,
		controller: AbortController,
		laneKey?: string,
	): Promise<R[]> {
		const defaults = this.defaults.get(name);
		const mode: ExecMode = options.mode ?? defaults?.mode ?? "series";
		const timeoutMs = options.timeoutMs ?? defaults?.timeoutMs ?? this.defaultTimeoutMs;
		const source = options.source ?? UNKNOWN;
		const seq = ++this.seq;
		const startedAt = Date.now();
		const t0 = now();
		options = { ...options };
		this.liveOptions.add(options);
		this.activeRuns.set(controller, { playerId: options.playerId, execName: name, laneKey });
		const parentTag = options.parent !== undefined ? ` parent=${options.parent}` : "";
		const handlerCount = (this.handlers.get(name) ?? []).length;
		this.log(
			"debug",
			`[bus:exec:start] ${name} seq=${seq}${parentTag} mode=${mode} handlers=${handlerCount}${fmtPlayer(options.playerId)} source=${source}`,
		);

		// Timers are deliberately NOT unref'd: a run that is still waiting is in-flight work, and its timeout is what
		// ends it. `dispose()` aborts every run and the `finally` below clears the timer.
		let timer: ReturnType<typeof setTimeout> | undefined;
		if (timeoutMs > 0) {
			timer = setTimeout(
				() =>
					controller.abort(
						new BusExecError("TIMEOUT", `exec ${name} timed out after ${timeoutMs}ms`, {
							execName: name,
							playerId: options.playerId,
						}),
					),
				timeoutMs,
			);
		}
		const external = options.signal;
		const onExternalAbort = () =>
			controller.abort(
				isBusExecError(external?.reason) ?
					external?.reason
				:	new BusExecError("ABORTED", `exec ${name} aborted`, {
						execName: name,
						playerId: options.playerId,
						cause: external?.reason,
					}),
			);
		if (external) {
			if (external.aborted) onExternalAbort();
			else external.addEventListener("abort", onExternalAbort, { once: true });
		}

		const state: RunState = { input, stopped: false, results: [], data: {} };
		let nonAfterCount = 0;
		let found = false; // mode "first": a handler already produced a value
		let status: TraceStatus = "ok";
		let errorText: string | undefined;
		try {
			if (controller.signal.aborted) throw controller.signal.reason;
			const list = (this.handlers.get(name) ?? []).slice();
			for (const stage of STAGES) {
				if (state.stopped) break;
				const stageHandlers = list.filter((h) => h.stage === stage);
				if (!stageHandlers.length) continue;
				if (mode === "parallel") {
					const outcomes = await raceAbort(
						Promise.all(stageHandlers.map((h) => this.callHandler(h, name, state, controller, options, source, seq))),
						controller.signal,
					);
					for (const outcome of outcomes) if (outcome.ran) state.results.push(outcome.value);
					if (outcomes.some((o) => o.ran && o.stopped)) state.stopped = true;
				} else {
					for (const handler of stageHandlers) {
						if (state.stopped) break;
						// `first`: once a value exists, the remaining fallbacks of `before`/`main` are skipped, but `after` handlers
						// (post-processing / commit steps) still run.
						if (mode === "first" && found && stage !== "after") break;
						const outcome = await raceAbort(
							this.callHandler(handler, name, state, controller, options, source, seq),
							controller.signal,
						);
						if (!outcome.ran) continue;
						state.results.push(outcome.value);
						if (mode === "first" && stage !== "after" && outcome.value !== undefined) found = true;
					}
				}
				if (stage !== "after") nonAfterCount = state.results.length;
			}
			if (state.stopped) status = "stopped";
			this.nonAfterCounts.set(state.results, nonAfterCount);
			return state.results as R[];
		} catch (error) {
			const reason = controller.signal.aborted ? controller.signal.reason : error;
			const wrapped = this.wrap(reason ?? error, name, options.playerId);
			status = statusOf(wrapped);
			errorText = wrapped.message;
			throw wrapped;
		} finally {
			if (timer) clearTimeout(timer);
			external?.removeEventListener("abort", onExternalAbort);
			this.activeRuns.delete(controller);
			this.liveOptions.delete(options);
			this.record({
				seq,
				parent: options.parent,
				kind: "exec",
				name,
				playerId: options.playerId,
				source,
				startedAt,
				durationMs: now() - t0,
				status,
				error: errorText,
			});
		}
	}

	private async callHandler(
		handler: HandlerEntry,
		name: string,
		state: RunState,
		run: AbortController,
		options: ExecOptions,
		source: BusSource,
		execSeq: number,
	): Promise<{ ran: boolean; value: unknown; stopped: boolean }> {
		const own = new AbortController();
		const onRunAbort = () => own.abort(run.signal.reason);
		if (run.signal.aborted) own.abort(run.signal.reason);
		else run.signal.addEventListener("abort", onRunAbort, { once: true });

		const seq = ++this.seq;
		const startedAt = Date.now();
		const t0 = now();
		let stoppedHere = false;
		const ctx = this.makeContext(handler, name, state, own, options, source, seq, () => {
			stoppedHere = true;
			state.stopped = true;
		});
		const done = (status: TraceStatus, error?: string) =>
			this.record({
				seq,
				parent: execSeq,
				kind: "handler",
				name,
				playerId: options.playerId,
				source,
				handlerId: handler.id,
				owner: handler.owner,
				stage: handler.stage,
				startedAt,
				durationMs: now() - t0,
				status,
				error,
			});

		try {
			if (own.signal.aborted) throw own.signal.reason;
			if (handler.when && !handler.when(ctx)) {
				done("skipped");
				return { ran: false, value: undefined, stopped: false };
			}
			if (handler.once) {
				if (handler.consumed) {
					done("skipped");
					return { ran: false, value: undefined, stopped: false };
				}
				handler.consumed = true;
				this.removeHandler(handler);
			}
			this.log(
				"debug",
				`[bus:handler:start] ${name} seq=${seq} parent=${execSeq} stage=${handler.stage} handler=${handler.id}${fmtPlayer(options.playerId)} source=${source}`,
			);
			let pending: Promise<unknown> = Promise.resolve().then(() => handler.fn(ctx));
			let handlerTimer: ReturnType<typeof setTimeout> | undefined;
			if (handler.timeoutMs && handler.timeoutMs > 0) {
				const limit = handler.timeoutMs;
				const timeout = new Promise<never>((_, reject) => {
					handlerTimer = setTimeout(() => {
						const error = new BusExecError("TIMEOUT", `handler ${handler.id} timed out after ${limit}ms`, {
							execName: name,
							handlerId: handler.id,
							owner: handler.owner,
							playerId: options.playerId,
						});
						own.abort(error);
						reject(error);
					}, limit);
				});
				pending = Promise.race([pending, timeout]);
			}
			let value: unknown;
			try {
				value = await raceAbort(pending, own.signal);
			} finally {
				if (handlerTimer) clearTimeout(handlerTimer);
			}
			const duration = now() - t0;
			done("ok");
			this.warnIfSlow(handler, name, options.playerId, duration);
			return { ran: true, value, stopped: stoppedHere };
		} catch (error) {
			const wrapped = this.wrap(error, name, options.playerId, handler);
			if (run.signal.aborted && run.signal.reason === wrapped) {
				// The whole run was aborted (timeout, lane replacement, caller abort or a sibling failed).
				done(statusOf(wrapped), wrapped.message);
				throw wrapped;
			}
			const failure = wrapped.code === "TIMEOUT" ? "TIMEOUT" : "ERROR";
			if (handler.optional) {
				done("error", wrapped.message);
				this.logHandlerFailure("warn", failure, handler, name, options.playerId, wrapped, true);
				return { ran: true, value: undefined, stopped: stoppedHere };
			}
			done(statusOf(wrapped), wrapped.message);
			this.logHandlerFailure("error", failure, handler, name, options.playerId, wrapped, false);
			run.abort(wrapped);
			throw wrapped;
		} finally {
			run.signal.removeEventListener("abort", onRunAbort);
		}
	}

	private makeContext(
		handler: HandlerEntry,
		name: string,
		state: RunState,
		own: AbortController,
		options: ExecOptions,
		source: BusSource,
		seq: number,
		stop: () => void,
	): ExecContext {
		const child = (extra?: ExecOptions): ExecOptions => ({
			playerId: options.playerId,
			signal: own.signal,
			source: handler.owner,
			parent: seq,
			...extra,
		});
		return {
			get playerId() {
				return options.playerId;
			},
			name,
			get input() {
				return state.input;
			},
			set input(value: unknown) {
				state.input = value;
			},
			results: state.results,
			data: state.data,
			signal: own.signal,
			source,
			seq,
			handler: { id: handler.id, owner: handler.owner, stage: handler.stage },
			stop,
			exec: (n, i, o) => this.exec(n, i, child(o)),
			try: (n, i, o) => this.try(n, i, child(o)),
			value: (n, i, o) => this.value(n, i, child(o)),
		};
	}

	// ───────────────────────────── observability ─────────────────────────────

	/** Write a line through the bus logger (used by the flows engine so everything lands in one place). */
	public logLine(level: "debug" | "warn" | "error", message: string, meta?: Record<string, unknown>): void {
		this.log(level, message, meta);
	}

	public recent(filter: TraceFilter = {}): TraceRecord[] {
		const out = this.traceBuffer.filter(
			(r) =>
				(filter.kind === undefined || r.kind === filter.kind) &&
				(filter.name === undefined || r.name === filter.name) &&
				(filter.playerId === undefined || r.playerId === filter.playerId) &&
				(filter.status === undefined || r.status === filter.status),
		);
		return filter.limit !== undefined && filter.limit >= 0 ? out.slice(Math.max(0, out.length - filter.limit)) : out;
	}

	public onTrace(listener: (record: TraceRecord) => void): () => void {
		this.traceListeners.add(listener);
		return () => void this.traceListeners.delete(listener);
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		const reason = new BusExecError("DISPOSED", "Bus disposed", { execName: "*" });
		for (const controller of [...this.activeRuns.keys()]) {
			controller.abort(reason);
		}
		for (const laneState of this.lanes.values()) {
			for (const queued of [...laneState.queued]) {
				if (!queued.signal.aborted) queued.abort(reason);
			}
		}
		this.handlers.clear();
		this.listeners.clear();
		this.lanes.clear();
		this.defaults.clear();
		this.metas.clear();
		this.traceListeners.clear();
		this.traceBuffer.length = 0;
	}

	// ───────────────────────────── internals ─────────────────────────────

	private removeHandler(entry: HandlerEntry): void {
		const list = this.handlers.get(entry.name);
		if (!list) return;
		const kept = list.filter((h) => h !== entry);
		if (kept.length) this.handlers.set(entry.name, kept);
		else this.handlers.delete(entry.name);
	}

	private record(record: TraceRecord): void {
		if (this.traceLimit > 0) {
			this.traceBuffer.push(record);
			if (this.traceBuffer.length > this.traceLimit) this.traceBuffer.splice(0, this.traceBuffer.length - this.traceLimit);
		}
		for (const listener of this.traceListeners) {
			try {
				listener(record);
			} catch {
				/* a trace listener must never affect the bus */
			}
		}
	}

	private wrap(error: unknown, execName: string, playerId?: string, handler?: HandlerEntry): BusExecError {
		if (isBusExecError(error)) return error;
		const message = error instanceof Error ? error.message : String(error);
		return new BusExecError("HANDLER_ERROR", `${handler ? `handler ${handler.id}` : `exec ${execName}`} failed: ${message}`, {
			execName,
			playerId,
			handlerId: handler?.id,
			owner: handler?.owner,
			cause: error,
		});
	}

	private warnIfSlow(handler: HandlerEntry, name: string, playerId: string | undefined, durationMs: number): void {
		const limit = this.defaults.get(name)?.slowMs ?? this.slowMs;
		if (limit > 0 && durationMs > limit) {
			this.log(
				"warn",
				`[bus] SLOW exec ${name} handler=${handler.id} owner=${handler.owner}${fmtPlayer(playerId)} ${Math.round(durationMs)}ms (>${limit}ms)`,
				{
					name,
					handlerId: handler.id,
					durationMs,
				},
			);
		}
	}

	private logHandlerFailure(
		level: "warn" | "error",
		kind: "TIMEOUT" | "ERROR",
		handler: HandlerEntry,
		name: string,
		playerId: string | undefined,
		error: BusExecError,
		optional: boolean,
	): void {
		if (error.logged) return;
		error.logged = true;
		const tail = optional ? " (optional, continuing)" : "";
		this.log(
			level,
			`[bus] ${kind} exec ${name} handler=${handler.id} owner=${handler.owner}${fmtPlayer(playerId)}: ${error.message}${tail}`,
			{
				name,
				handlerId: handler.id,
				error,
			},
		);
	}

	private logListenerError(type: string, error: unknown): void {
		this.log("error", `[bus] ERROR event listener for "${type}": ${error instanceof Error ? error.message : String(error)}`, {
			type,
			error,
		});
	}
}

function lastDefined<R>(values: readonly R[], end = values.length): R | undefined {
	for (let i = Math.min(end, values.length) - 1; i >= 0; i--) if (values[i] !== undefined) return values[i];
	return undefined;
}

function statusOf(error: BusExecError): TraceStatus {
	switch (error.code) {
		case "TIMEOUT":
			return "timeout";
		case "LANE_REPLACED":
			return "replaced";
		case "ABORTED":
		case "DISPOSED":
			return "aborted";
		default:
			return "error";
	}
}

function fmtPlayer(playerId: string | undefined): string {
	return playerId ? ` player=${playerId}` : "";
}
