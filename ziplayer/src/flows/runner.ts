import type { Bus } from "../bus/Bus";
import { BusExecError } from "../bus/errors";
import type { ExecContext } from "../bus/types";
import type { CodeNode, EmitNode, ExecNode, FlowContext, FlowDef, FlowState, IfNode, Node, ParNode } from "./types";

interface Run {
	readonly bus: Bus;
	readonly flow: string;
	readonly state: FlowState;
	readonly bctx: ExecContext;
	readonly signal: AbortSignal;
}

/** Objects returned by flow handlers, so `FlowRegistry.run` can tell the flow state apart from other handlers' values. */
export const flowStates = new WeakSet<object>();

export async function runFlow(bus: Bus, def: FlowDef, input: unknown, bctx: ExecContext): Promise<FlowState> {
	const state: FlowState = input && typeof input === "object" ? { ...(input as FlowState) } : {};
	flowStates.add(state);
	const playerTag = bctx.playerId ? ` player=${bctx.playerId}` : "";
	bus.logLine("debug", `[flow] START ${def.name}${playerTag} steps=${def.nodes.length}`);
	try {
		await runNodes(def.nodes, { bus, flow: def.name, state, bctx, signal: bctx.signal });
		bus.logLine("debug", `[flow] END ${def.name}${playerTag} status=ok`);
		return state;
	} catch (error) {
		bus.logLine("debug", `[flow] END ${def.name}${playerTag} status=error: ${message(error)}`);
		bus.emit(bctx.playerId ?? "*", "flow.error", { flow: def.name, state, error });
		throw error;
	}
}

async function runNodes(nodes: readonly Node[], run: Run): Promise<void> {
	for (const node of nodes) {
		throwIfAborted(run.signal);
		await runNode(node, run);
	}
}

function runNode(node: Node, run: Run): Promise<void> {
	switch (node.kind) {
		case "exec":
			return runExec(node, run);
		case "code":
			return runCode(node, run);
		case "emit":
			return runEmit(node, run);
		case "if":
			return runIf(node, run);
		case "par":
			return runPar(node, run);
	}
}

function resolveTimeout(
	timeoutMs: number | ((s: FlowState) => number | undefined) | undefined,
	state: FlowState,
): number | undefined {
	return typeof timeoutMs === "function" ? timeoutMs(state) : timeoutMs;
}

async function runExec(node: ExecNode, run: Run): Promise<void> {
	const { opts } = node;
	if (opts.when && !opts.when(run.state)) {
		run.bus.logLine("debug", `[flow] SKIP ${run.flow} step=${node.id} exec=${node.name} (when=false)`);
		return;
	}
	const input = opts.in ? opts.in(run.state) : run.state;
	const timeoutMs = resolveTimeout(opts.timeoutMs, run.state);
	const attempts = 1 + Math.max(0, opts.retry?.times ?? 0);
	for (let attempt = 1; ; attempt++) {
		try {
			const values = await run.bctx.exec(node.name, input, { signal: run.signal, mode: opts.mode, timeoutMs });
			if (opts.require && values.length === 0) {
				throw new BusExecError(
					"NO_HANDLER",
					`flow ${run.flow}: step "${node.id}" requires a handler for "${node.name}" but none is registered`,
					{
						execName: node.name,
						playerId: run.bctx.playerId,
					},
				);
			}
			if (opts.out) run.state[opts.out] = opts.outAll ? values : lastDefined(values);
			return;
		} catch (error) {
			throwIfAborted(run.signal);
			if (attempt < attempts) {
				run.bus.logLine("warn", `[flow] RETRY ${run.flow} step=${node.id} (${attempt}/${attempts - 1}): ${message(error)}`);
				await sleep((opts.retry?.backoffMs ?? 0) * attempt, run.signal);
				continue;
			}
			if (opts.optional) {
				run.bus.logLine("warn", `[flow] ERROR ${run.flow} step=${node.id} (optional, continuing): ${message(error)}`);
				return;
			}
			throw error;
		}
	}
}

async function runCode(node: CodeNode, run: Run): Promise<void> {
	const { opts } = node;
	if (opts.when && !opts.when(run.state)) {
		run.bus.logLine("debug", `[flow] SKIP ${run.flow} step=${node.id} (code, when=false)`);
		return;
	}
	run.bus.logLine("debug", `[flow] CODE ${run.flow} step=${node.id}`);
	const calls = opts.calls ? new Set(opts.calls) : undefined;
	const check = (name: string) => {
		if (calls && !calls.has(name)) {
			run.bus.logLine(
				"warn",
				`[flow] ${run.flow} step=${node.id} called "${name}" which is not declared in calls: ${[...calls].join(", ") || "(none)"}`,
			);
		}
	};
	const ctx: FlowContext = {
		state: run.state,
		playerId: run.bctx.playerId,
		flow: run.flow,
		signal: run.signal,
		exec: (name, input, o) => (check(name), run.bctx.exec(name, input, { signal: run.signal, ...o })),
		try: (name, input, o) => (check(name), run.bctx.try(name, input, { signal: run.signal, ...o })),
		value: (name, input, o) => (check(name), run.bctx.value(name, input, { signal: run.signal, ...o })),
		emit: (type, payload) => void run.bus.emit(run.bctx.playerId ?? "", type, payload, `flow:${run.flow}`),
	};
	try {
		let pending: Promise<unknown> = Promise.resolve().then(() => opts.run(ctx));
		const timeoutMs = resolveTimeout(opts.timeoutMs, run.state);
		if (timeoutMs && timeoutMs > 0) pending = withTimeout(pending, timeoutMs, `step "${node.id}" of flow ${run.flow}`, run);
		await abortable(pending, run.signal);
	} catch (error) {
		throwIfAborted(run.signal);
		if (opts.optional) {
			run.bus.logLine("warn", `[flow] ERROR ${run.flow} step=${node.id} (optional, continuing): ${message(error)}`);
			return;
		}
		throw error;
	}
}

async function runEmit(node: EmitNode, run: Run): Promise<void> {
	if (node.when && !node.when(run.state)) {
		run.bus.logLine("debug", `[flow] SKIP ${run.flow} emit=${node.event} (when=false)`);
		return;
	}
	run.bus.emit(run.bctx.playerId ?? "", node.event, node.payload ? node.payload(run.state) : undefined, `flow:${run.flow}`);
}

async function runIf(node: IfNode, run: Run): Promise<void> {
	const matched = node.pred(run.state);
	const branch =
		matched ? "then"
		: node.else.length > 0 ? "else"
		: "none";
	run.bus.logLine("debug", `[flow] IF ${run.flow} step=${node.id} branch=${branch}`);
	await runNodes(matched ? node.then : node.else, run);
}

async function runPar(node: ParNode, run: Run): Promise<void> {
	const { opts } = node;
	if (opts.when && !opts.when(run.state)) {
		run.bus.logLine("debug", `[flow] SKIP ${run.flow} group=${node.id} (par, when=false)`);
		return;
	}
	run.bus.logLine(
		"debug",
		`[flow] PAR ${run.flow} group=${node.id} branches=[${node.branches.map((b) => b.id).join(",")}] join=${opts.join ?? "all"}`,
	);
	const required = new Set(opts.required ?? []);
	const group = new AbortController();
	const onParentAbort = () => group.abort(run.signal.reason);
	if (run.signal.aborted) group.abort(run.signal.reason);
	else run.signal.addEventListener("abort", onParentAbort, { once: true });

	let fail: (error: unknown) => void = () => undefined;
	const fatal = new Promise<never>((_, reject) => {
		fail = (error) => {
			if (!group.signal.aborted) group.abort(error);
			reject(error);
		};
	});
	fatal.catch(() => undefined);
	group.signal.addEventListener("abort", () => fail(group.signal.reason), { once: true });

	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutMs = resolveTimeout(opts.timeoutMs, run.state);
	if (timeoutMs && timeoutMs > 0) {
		const ms = timeoutMs;
		timer = setTimeout(
			() =>
				fail(
					new BusExecError("TIMEOUT", `flow ${run.flow}: group "${node.id}" timed out after ${ms}ms`, {
						execName: `${run.flow}:${node.id}`,
						playerId: run.bctx.playerId,
					}),
				),
			ms,
		);
	}

	const branchRun: Run = { ...run, signal: group.signal };
	const branches = node.branches.map(async (branch): Promise<boolean> => {
		run.bus.logLine("debug", `[flow] PAR:BRANCH ${run.flow} group=${node.id} branch=${branch.id} start`);
		try {
			await runNodes(branch.nodes, branchRun);
			run.bus.logLine("debug", `[flow] PAR:BRANCH ${run.flow} group=${node.id} branch=${branch.id} done`);
			return true;
		} catch (error) {
			if (group.signal.aborted) {
				run.bus.logLine("debug", `[flow] PAR:BRANCH ${run.flow} group=${node.id} branch=${branch.id} aborted`);
				return false;
			}
			if (required.has(branch.id)) {
				fail(error);
				return false;
			}
			run.bus.logLine("warn", `[flow] ERROR ${run.flow} group=${node.id} branch=${branch.id} (optional): ${message(error)}`);
			return false;
		}
	});

	const requiredIndices = node.branches.map((b, i) => (required.has(b.id) ? i : -1)).filter((i) => i >= 0);
	const joinMode = opts.join ?? "all";
	let completed = false;
	try {
		if (joinMode === "race") {
			const firstSuccess = new Promise<void>((resolve, reject) => {
				let left = branches.length;
				if (!left) resolve();
				for (const p of branches) {
					p.then((ok) => {
						if (ok) resolve();
						else if (--left === 0) {
							reject(
								new BusExecError("HANDLER_ERROR", `flow ${run.flow}: every branch of group "${node.id}" failed`, {
									execName: `${run.flow}:${node.id}`,
								}),
							);
						}
					});
				}
			});
			await Promise.race([firstSuccess, fatal]);
		} else if (joinMode === "required") {
			const reqBranches = requiredIndices.map((i) => branches[i]);
			if (reqBranches.length > 0) {
				await Promise.race([Promise.all(reqBranches), fatal]);
			}
		} else {
			await Promise.race([Promise.all(branches), fatal]);
		}
		completed = true;
	} catch (error) {
		throwIfAborted(run.signal);
		if (opts.optional) {
			run.bus.logLine("warn", `[flow] ERROR ${run.flow} group=${node.id} (optional, continuing): ${message(error)}`);
			return;
		}
		throw error;
	} finally {
		if (timer) clearTimeout(timer);
		run.signal.removeEventListener("abort", onParentAbort);
		if ((!completed || joinMode !== "required") && !group.signal.aborted)
			group.abort(new BusExecError("ABORTED", `group "${node.id}" finished`, { execName: `${run.flow}:${node.id}` }));
	}
}

// ───────────────────────────── helpers ─────────────────────────────

function throwIfAborted(signal: AbortSignal): void {
	if (signal.aborted) throw signal.reason;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		promise.catch(() => undefined);
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => (signal.removeEventListener("abort", onAbort), resolve(value)),
			(error) => (signal.removeEventListener("abort", onAbort), reject(error)),
		);
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string, run: Run): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(
			() =>
				reject(
					new BusExecError("TIMEOUT", `${what} timed out after ${ms}ms`, { execName: run.flow, playerId: run.bctx.playerId }),
				),
			ms,
		);
		promise.then(
			(value) => (clearTimeout(timer), resolve(value)),
			(error) => (clearTimeout(timer), reject(error)),
		);
	});
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return abortable(new Promise<void>((resolve) => setTimeout(resolve, ms)), signal);
}

function lastDefined<T>(values: T[]): T | undefined {
	for (let i = values.length - 1; i >= 0; i--) if (values[i] !== undefined) return values[i];
	return undefined;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
