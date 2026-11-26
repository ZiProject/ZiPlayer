import { EventEmitter } from "events";
import type {
	BusOptions,
	BusPoolAck,
	BusPoolError,
	BusPoolProgress,
	BusPoolRejected,
	BusPoolRequest,
	BusPoolResult,
	BusPoolStatus,
	BusRequestErrorReason,
	BusRpcContext,
	BusRpcOptions,
	PlayerAction,
	PlayerActionExecutionContext,
	PlayerEvent,
	PlayerEventArgsMap,
	PlayerEventType,
	PlayerInput,
	PlayerOutput,
	PlayerQuery,
	PlayerQueryHandler,
	PlayerQueryMap,
	PlayerRequestId,
	PlayerRequestInputType,
	PlayerRequestOptions,
	PlayerRequestProgress,
	PlayerRequestReply,
	PlayerRpcMap,
	PlayerSessionId,
} from "../types";

import { BUS_CHANNEL, BUS_EVENT, BUS_OUTPUT, BUS_REQUEST } from "./BusContract";
import { PlayerActionPriority } from "../types/bus";
import { BusLatencyTrace } from "../controller/BusLatencyTrace";

export type * from "../types/bus";

export { PlayerActionPriority } from "../types/bus";

type DistributiveOmit<T, K extends PropertyKey> = T extends any ? Omit<T, K> : never;

interface RequestContract {
	success: PlayerOutput["type"];
	error: PlayerOutput["type"];
	progress?: PlayerOutput["type"];
}

const REQUESTS: Record<PlayerRequestInputType, RequestContract> = {
	[BUS_REQUEST.connectionConnect]: {
		success: BUS_OUTPUT.connectionConnected,
		error: BUS_OUTPUT.connectionError,
		progress: BUS_OUTPUT.connectionConnecting,
	},
	[BUS_REQUEST.connectionDisconnect]: {
		success: BUS_OUTPUT.connectionDisconnected,
		error: BUS_OUTPUT.connectionError,
	},
	[BUS_REQUEST.connectionReconnect]: {
		success: BUS_OUTPUT.connectionConnected,
		error: BUS_OUTPUT.connectionError,
		progress: BUS_OUTPUT.connectionConnecting,
	},
	[BUS_REQUEST.preloadRequest]: {
		success: BUS_OUTPUT.preloadReady,
		error: BUS_OUTPUT.preloadFailed,
		progress: BUS_OUTPUT.preloadLoading,
	},
	[BUS_REQUEST.recoveryRecover]: {
		success: BUS_OUTPUT.recoveryRecovered,
		error: BUS_OUTPUT.recoveryFailed,
		progress: BUS_OUTPUT.recoveryRetrying,
	},
	[BUS_REQUEST.resourceRefresh]: {
		success: BUS_OUTPUT.resourceRefreshed,
		error: BUS_OUTPUT.resourceError,
	},
};

const OUTPUT_TO_REQUEST_TYPE = new Map<string, { role: "success" | "error" | "progress"; requestType: PlayerRequestInputType }>();
for (const [reqType, contract] of Object.entries(REQUESTS) as Array<[PlayerRequestInputType, RequestContract]>) {
	OUTPUT_TO_REQUEST_TYPE.set(contract.success, { role: "success", requestType: reqType });
	OUTPUT_TO_REQUEST_TYPE.set(contract.error, { role: "error", requestType: reqType });
	if (contract.progress) OUTPUT_TO_REQUEST_TYPE.set(contract.progress, { role: "progress", requestType: reqType });
}

export const DEFAULT_BUS_ACK_TIMEOUT_MS = 200;

export class BusRequestError extends Error {
	public constructor(
		public readonly reason: BusRequestErrorReason,
		public readonly inputType: string,
		message: string,
	) {
		super(message);
		this.name = "BusRequestError";
	}
}

type RpcHandler<TRequest, TResponse> = (request: TRequest, context: BusRpcContext) => TResponse | Promise<TResponse>;

export interface BusDispatchOptions {
	timeoutMs?: number;
	ackTimeoutMs?: number;
	signal?: AbortSignal;
	kind?: BusPoolRequest["kind"];
	onProgress?: (progress: unknown) => void;
}

export interface BusHandleContext {
	readonly playerId: string;
	readonly requestId: PlayerRequestId;
	readonly signal: AbortSignal;
	readonly timestamp: number;
	readonly type: string;
}

/**
 * Bus is an EventEmitter-based request/response pool shared by every player and controller.
 *
 * Flow:
 *   1. Caller (e.g. Player) drops a request into the pool (`bus.emit(BUS_CHANNEL.request, ...)` via `dispatch()`/`request()`/`requestRpc()`)
 *      and waits on `bus.on(...)` for `ack`, `result`, `error`, or `rejected`.
 *   2. Controllers listen on `bus.on(BUS_CHANNEL.request, ...)`, ignore commands they do not handle,
 *      emit `bus.ack(...)` ("đã nhận và đang xử lý") for commands they own, execute, and emit
 *      `bus.replyResult(...)` or `bus.replyError(...)` back into the pool.
 *   3. The Bus supervises every in-flight request: if no controller acknowledges within `ackTimeoutMs`,
 *      Bus rejects the request and notifies listeners via `BUS_CHANNEL.rejected` and `BUS_CHANNEL.status`.
 */
export class Bus extends EventEmitter {
	private readonly outputListeners = new Map<PlayerOutput["type"], Set<(event: PlayerOutput) => void>>();
	private readonly eventListeners = new Map<PlayerEventType, Map<string, Set<(event: PlayerEvent) => void>>>();
	private readonly registeredRpcTypes = new Map<string, Set<() => void>>();
	private readonly registeredInputTypes = new Map<string, Set<() => void>>();
	private readonly registeredQueryTypes = new Map<string, Set<() => void>>();
	private readonly pendingRequests = new Set<() => void>();
	private readonly inFlightRequests = new Map<string, { type: string; acked: boolean; settled: boolean; controller?: string }>();
	private readonly playerIdAliases = new Map<string, string>();
	private readonly latencyTrace?: BusLatencyTrace;
	private readonly ackTimeoutMs: number;
	private readonly defaultTimeoutMs?: number;
	private actionListenerSeq = 0;
	private disposed = false;

	public constructor(optionsOrTrace?: BusOptions | BusLatencyTrace) {
		super();
		this.setMaxListeners(0);
		if (optionsOrTrace instanceof BusLatencyTrace) {
			this.latencyTrace = optionsOrTrace;
			this.ackTimeoutMs = DEFAULT_BUS_ACK_TIMEOUT_MS;
		} else {
			this.latencyTrace = optionsOrTrace?.latencyTrace;
			this.ackTimeoutMs = Math.max(10, optionsOrTrace?.ackTimeoutMs ?? DEFAULT_BUS_ACK_TIMEOUT_MS);
			this.defaultTimeoutMs = optionsOrTrace?.defaultTimeoutMs;
		}
	}

	public replacePlayerIdAlias(currentId: string, nextId: string, routingId: string): void {
		if (currentId !== routingId) this.playerIdAliases.delete(currentId);
		if (nextId === routingId) {
			this.playerIdAliases.delete(nextId);
		} else {
			this.playerIdAliases.set(nextId, routingId);
		}
	}

	public resolvePlayerId(playerId: string): string {
		if (this.playerIdAliases.size === 0) return playerId;
		return this.playerIdAliases.get(playerId) ?? playerId;
	}

	public get isDisposed(): boolean {
		return this.disposed;
	}

	// ---------------------------------------------------------------------
	// EventEmitter Pool Supervision Helpers (ACK / Result / Error / Status)
	// ---------------------------------------------------------------------

	private emitStatus(status: BusPoolStatus): void {
		if (this.disposed) return;
		this.emit(BUS_CHANNEL.status, status);
	}

	public ack(request: Pick<BusPoolRequest, "requestId" | "playerId" | "type">, controller = "controller"): void {
		if (this.disposed) return;
		const ackEvent: BusPoolAck = {
			requestId: request.requestId,
			playerId: request.playerId,
			type: request.type,
			controller,
			timestamp: Date.now(),
		};
		this.emit(BUS_CHANNEL.ack, ackEvent);
	}

	public replyProgress<TProgress = unknown>(
		request: Pick<BusPoolRequest, "requestId" | "playerId" | "type">,
		progress: TProgress,
		controller?: string,
	): void {
		if (this.disposed) return;
		const event: BusPoolProgress<TProgress> = {
			requestId: request.requestId,
			playerId: request.playerId,
			type: request.type,
			controller,
			progress,
			timestamp: Date.now(),
		};
		this.emit(BUS_CHANNEL.progress, event);
	}

	public replyResult<TResult = unknown>(
		request: Pick<BusPoolRequest, "requestId" | "playerId" | "type">,
		result: TResult,
		controller?: string,
	): void {
		if (this.disposed) return;
		const event: BusPoolResult<TResult> = {
			requestId: request.requestId,
			playerId: request.playerId,
			type: request.type,
			controller,
			result,
			timestamp: Date.now(),
		};
		this.emit(BUS_CHANNEL.result, event);
	}

	public replyError(
		request: Pick<BusPoolRequest, "requestId" | "playerId" | "type">,
		error: unknown,
		controller?: string,
	): void {
		if (this.disposed) return;
		const normalized = error instanceof Error ? error : new Error(String(error ?? "request failed"));
		const event: BusPoolError = {
			requestId: request.requestId,
			playerId: request.playerId,
			type: request.type,
			controller,
			error: normalized,
			timestamp: Date.now(),
		};
		this.emit(BUS_CHANNEL.error, event);
	}

	/**
	 * Registers a controller listener on `BUS_CHANNEL.request`.
	 * The listener ignores requests that do not match `matcher`; when matched, it
	 * acknowledges immediately (`bus.ack`), runs `handler`, and emits the result or
	 * error back to the Bus.
	 */
	public handle<TPayload = any, TResult = any>(
		controllerName: string,
		matcher: string | readonly string[] | ((request: BusPoolRequest<TPayload>) => boolean),
		handler: (payload: TPayload, context: BusHandleContext) => TResult | Promise<TResult>,
		options: { kind?: BusPoolRequest["kind"] } = {},
	): () => void {
		const matchFn =
			typeof matcher === "function" ? matcher
			: Array.isArray(matcher) ? (req: BusPoolRequest) => matcher.includes(req.type)
			: (req: BusPoolRequest) => req.type === matcher;

		const onRequest = (envelope: BusPoolRequest<TPayload>) => {
			if (this.disposed) return;
			if (options.kind && envelope.kind && envelope.kind !== options.kind) return;
			if (!matchFn(envelope)) return;

			this.ack(envelope, controllerName);
			const context: BusHandleContext = {
				playerId: envelope.playerId,
				requestId: envelope.requestId,
				signal: envelope.signal,
				timestamp: envelope.timestamp,
				type: envelope.type,
			};
			try {
				const value = handler(envelope.payload, context);
				if (value && typeof (value as Promise<TResult>).then === "function") {
					(value as Promise<TResult>).then(
						(res) => this.replyResult(envelope, res, controllerName),
						(err) => this.replyError(envelope, err, controllerName),
					);
				} else {
					this.replyResult(envelope, value, controllerName);
				}
			} catch (err) {
				this.replyError(envelope, err, controllerName);
			}
		};

		this.on(BUS_CHANNEL.request, onRequest);
		return () => {
			this.off(BUS_CHANNEL.request, onRequest);
		};
	}

	/**
	 * Drops a request into the Bus EventEmitter pool and waits via `bus.on(...)`
	 * for ACK + result/error, rejecting automatically if no controller acknowledges
	 * within `ackTimeoutMs` or if `timeoutMs` expires.
	 */
	public dispatch<TPayload = unknown, TResult = unknown>(
		playerId: string,
		type: string,
		payload: TPayload,
		options: BusDispatchOptions & { requestId?: PlayerRequestId } = {},
	): Promise<TResult> {
		const routingId = this.resolvePlayerId(playerId);
		if (this.disposed) {
			return Promise.reject(new BusRequestError("disposed", type, `Bus is disposed; cannot dispatch "${type}"`));
		}
		if (options.signal?.aborted) {
			return Promise.reject(new BusRequestError("aborted", type, `Request "${type}" was aborted`));
		}

		const requestId = options.requestId ?? createPlayerRequestId();
		const startedAt = Date.now();
		const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
		const ackTimeoutMs = Math.max(1, options.ackTimeoutMs ?? this.ackTimeoutMs);
		const timeoutAbort = timeoutMs === undefined ? undefined : new AbortController();
		const signal =
			timeoutAbort ?
				options.signal ? AbortSignal.any([options.signal, timeoutAbort.signal])
				: timeoutAbort.signal
			:	(options.signal ?? new AbortController().signal);

		const envelope: BusPoolRequest<TPayload> = {
			requestId,
			playerId: routingId,
			type,
			payload,
			timestamp: startedAt,
			signal,
			kind: options.kind ?? "rpc",
		};

		return new Promise<TResult>((resolve, reject) => {
			const state = { type, acked: false, settled: false, controller: undefined as string | undefined };
			this.inFlightRequests.set(requestId, state);
			const cleanups: Array<() => void> = [];

			const settle = (fn: () => void) => {
				if (state.settled) return;
				state.settled = true;
				this.inFlightRequests.delete(requestId);
				this.pendingRequests.delete(cancelOnDispose);
				for (const cleanup of cleanups.splice(0)) cleanup();
				fn();
			};

			const cancelOnDispose = () => {
				const err = new BusRequestError("disposed", type, `Bus was disposed while awaiting "${type}"`);
				settle(() => {
					this.emitStatus({
						phase: "rejected",
						requestId,
						playerId: routingId,
						type,
						reason: "disposed",
						message: err.message,
						durationMs: Date.now() - startedAt,
						timestamp: Date.now(),
					});
					reject(err);
				});
			};
			this.pendingRequests.add(cancelOnDispose);

			const onAck = (event: BusPoolAck) => {
				if (event.requestId !== requestId || event.type !== type || state.settled) return;
				if (state.acked) return;
				state.acked = true;
				state.controller = event.controller;
				this.emitStatus({
					phase: "ack",
					requestId,
					playerId: routingId,
					type,
					controller: event.controller,
					durationMs: Date.now() - startedAt,
					timestamp: Date.now(),
				});
			};

			const onProgress = (event: BusPoolProgress) => {
				if (event.requestId !== requestId || event.type !== type || state.settled) return;
				this.emitStatus({
					phase: "progress",
					requestId,
					playerId: routingId,
					type,
					controller: event.controller ?? state.controller,
					durationMs: Date.now() - startedAt,
					timestamp: Date.now(),
				});
				options.onProgress?.(event.progress);
			};

			const onResult = (event: BusPoolResult<TResult>) => {
				if (event.requestId !== requestId || event.type !== type) return;
				const controller = event.controller ?? state.controller;
				settle(() => {
					this.emitStatus({
						phase: "result",
						requestId,
						playerId: routingId,
						type,
						controller,
						durationMs: Date.now() - startedAt,
						timestamp: Date.now(),
					});
					resolve(event.result);
				});
			};

			const onError = (event: BusPoolError) => {
				if (event.requestId !== requestId || event.type !== type) return;
				const controller = event.controller ?? state.controller;
				settle(() => {
					this.emitStatus({
						phase: "error",
						requestId,
						playerId: routingId,
						type,
						controller,
						message: event.error.message,
						durationMs: Date.now() - startedAt,
						timestamp: Date.now(),
					});
					reject(event.error);
				});
			};

			const onRejected = (event: BusPoolRejected) => {
				if (event.requestId !== requestId || event.type !== type) return;
				settle(() => reject(event.error));
			};

			this.on(BUS_CHANNEL.ack, onAck);
			this.on(BUS_CHANNEL.progress, onProgress);
			this.on(BUS_CHANNEL.result, onResult);
			this.on(BUS_CHANNEL.error, onError);
			this.on(BUS_CHANNEL.rejected, onRejected);
			cleanups.push(
				() => this.off(BUS_CHANNEL.ack, onAck),
				() => this.off(BUS_CHANNEL.progress, onProgress),
				() => this.off(BUS_CHANNEL.result, onResult),
				() => this.off(BUS_CHANNEL.error, onError),
				() => this.off(BUS_CHANNEL.rejected, onRejected),
			);

			if (options.signal && options.kind === "request") {
				const onCallerAbort = () => {
					const err = new BusRequestError("aborted", type, `Request "${type}" was aborted`);
					settle(() => {
						this.emitStatus({
							phase: "rejected",
							requestId,
							playerId: routingId,
							type,
							controller: state.controller,
							reason: "aborted",
							message: err.message,
							durationMs: Date.now() - startedAt,
							timestamp: Date.now(),
						});
						reject(err);
					});
				};
				options.signal.addEventListener("abort", onCallerAbort, { once: true });
				cleanups.push(() => options.signal?.removeEventListener("abort", onCallerAbort));
			}

			this.emitStatus({
				phase: "request",
				requestId,
				playerId: routingId,
				type,
				timestamp: startedAt,
			});

			// Drop request into the EventEmitter pool
			this.emit(BUS_CHANNEL.request, envelope);

			if (state.settled) return;

			// Supervision: reject if no controller acknowledged within ackTimeoutMs
			if (!state.acked) {
				const ackTimer = setTimeout(() => {
					if (state.acked || state.settled) return;
					const err = new BusRequestError(
						"unhandled",
						type,
						`No controller acknowledged request "${type}" within ${ackTimeoutMs}ms`,
					);
					const rejectedEvent: BusPoolRejected = {
						requestId,
						playerId: routingId,
						type,
						reason: "unhandled",
						error: err,
						timestamp: Date.now(),
					};
					settle(() => {
						this.emit(BUS_CHANNEL.rejected, rejectedEvent);
						this.emitStatus({
							phase: "rejected",
							requestId,
							playerId: routingId,
							type,
							reason: "unhandled",
							message: err.message,
							durationMs: Date.now() - startedAt,
							timestamp: Date.now(),
						});
						reject(err);
					});
				}, ackTimeoutMs);
				ackTimer.unref?.();
				cleanups.push(() => clearTimeout(ackTimer));
			}

			// Execution timeout guard (after ACK or overall)
			if (timeoutMs !== undefined) {
				const execTimer = setTimeout(() => {
					if (state.settled) return;
					const err = new BusRequestError("timeout", type, `Timed out after ${timeoutMs}ms awaiting "${type}"`);
					timeoutAbort?.abort(err);
					const rejectedEvent: BusPoolRejected = {
						requestId,
						playerId: routingId,
						type,
						reason: "timeout",
						error: err,
						timestamp: Date.now(),
					};
					settle(() => {
						this.emit(BUS_CHANNEL.rejected, rejectedEvent);
						this.emitStatus({
							phase: "timeout",
							requestId,
							playerId: routingId,
							type,
							controller: state.controller,
							reason: "timeout",
							message: err.message,
							durationMs: Date.now() - startedAt,
							timestamp: Date.now(),
						});
						reject(err);
					});
				}, timeoutMs);
				execTimer.unref?.();
				cleanups.push(() => clearTimeout(execTimer));
			}
		});
	}

	/**
	 * Synchronous pool dispatch for legacy sync callers: emits `BUS_CHANNEL.request`
	 * synchronously and reads the synchronous `bus:ack` / `bus:result` / `bus:error`
	 * emitted back onto the pool during the same `emit()` pass.
	 */
	public dispatchSync<TPayload = unknown, TResult = unknown>(
		playerId: string,
		type: string,
		payload: TPayload,
		options: { kind?: BusPoolRequest["kind"]; allowUnhandled?: boolean } = {},
	): TResult {
		const routingId = this.resolvePlayerId(playerId);
		if (this.disposed) {
			throw new BusRequestError("disposed", type, `Bus is disposed; cannot dispatch "${type}"`);
		}
		const requestId = createPlayerRequestId();
		const startedAt = Date.now();
		let acked = false;
		let settled = false;
		let resultValue: TResult | undefined;
		let errorValue: Error | undefined;
		let controllerName: string | undefined;

		const syncEntry = { type, acked: false, settled: false, controller: undefined as string | undefined };
		this.inFlightRequests.set(requestId, syncEntry);

		const onAck = (event: BusPoolAck) => {
			if (event.requestId !== requestId || event.type !== type) return;
			acked = true;
			syncEntry.acked = true;
			controllerName = event.controller;
		};
		const onResult = (event: BusPoolResult<TResult>) => {
			if (event.requestId !== requestId || event.type !== type || settled) return;
			settled = true;
			syncEntry.settled = true;
			resultValue = event.result;
		};
		const onError = (event: BusPoolError) => {
			if (event.requestId !== requestId || event.type !== type || settled) return;
			settled = true;
			syncEntry.settled = true;
			errorValue = event.error;
		};

		this.on(BUS_CHANNEL.ack, onAck);
		this.on(BUS_CHANNEL.result, onResult);
		this.on(BUS_CHANNEL.error, onError);
		try {
			this.emitStatus({
				phase: "request",
				requestId,
				playerId: routingId,
				type,
				timestamp: startedAt,
			});
			this.emit(BUS_CHANNEL.request, {
				requestId,
				playerId: routingId,
				type,
				payload,
				timestamp: startedAt,
				signal: new AbortController().signal,
				kind: options.kind ?? "rpc",
			} satisfies BusPoolRequest<TPayload>);
		} finally {
			this.inFlightRequests.delete(requestId);
			this.off(BUS_CHANNEL.ack, onAck);
			this.off(BUS_CHANNEL.result, onResult);
			this.off(BUS_CHANNEL.error, onError);
		}

		if (errorValue) throw errorValue;
		if (!acked) {
			if (options.allowUnhandled) return undefined as TResult;
			const err = new BusRequestError("unhandled", type, `No controller handled synchronous request "${type}"`);
			this.emitStatus({
				phase: "rejected",
				requestId,
				playerId: routingId,
				type,
				reason: "unhandled",
				message: err.message,
				durationMs: Date.now() - startedAt,
				timestamp: Date.now(),
			});
			throw err;
		}
		if (!settled) {
			throw new Error(`Request "${type}" (${controllerName ?? "controller"}) is asynchronous; await async call instead`);
		}
		return resultValue as TResult;
	}

	// ---------------------------------------------------------------------
	// Input / output bridge used by `request()`.
	// ---------------------------------------------------------------------
	public emitInput(event: PlayerInput): void {
		if (this.disposed) return;
		this.emit(BUS_CHANNEL.request, {
			requestId: event.requestId,
			playerId: event.playerId,
			type: event.type,
			payload: event,
			timestamp: Date.now(),
			signal: new AbortController().signal,
			kind: "request",
		} satisfies BusPoolRequest<PlayerInput>);
	}

	public emitOutput(event: PlayerOutput): void {
		if (this.disposed) return;
		this.dispatchFlat(this.outputListeners, event.type, event);

		// Bridge BUS_OUTPUT into the unified pool channels so `request()` / `dispatch()` settles via bus.on(...)
		const mapping = OUTPUT_TO_REQUEST_TYPE.get(event.type);
		if (mapping && event.requestId) {
			const requestType = this.inFlightRequests.get(event.requestId)?.type ?? mapping.requestType;
			const meta = {
				requestId: event.requestId,
				playerId: event.playerId,
				type: requestType,
			};
			if (mapping.role === "progress") {
				this.replyProgress(meta, event);
			} else if (mapping.role === "success") {
				this.replyResult(meta, event);
			} else if (mapping.role === "error") {
				const errObj = (event as any).error;
				this.replyError(
					meta,
					errObj instanceof Error ? errObj : new BusRequestError("unhandled", mapping.requestType, String(errObj ?? "request failed")),
				);
			}
		}
	}

	public onInput<K extends PlayerInput["type"]>(
		type: K,
		handler: (event: Extract<PlayerInput, { type: K }>) => void | Promise<void>,
	): () => void {
		const onRequest = (envelope: BusPoolRequest<Extract<PlayerInput, { type: K }>>) => {
			if (this.disposed || envelope.type !== type) return;
			this.ack(envelope, `input:${type}`);
			try {
				const payload =
					envelope.payload && typeof envelope.payload === "object" && "type" in (envelope.payload as any) ?
						envelope.payload
					:	({ ...(envelope.payload as any), type: envelope.type, requestId: envelope.requestId, playerId: envelope.playerId } as any);
				const res = handler(payload);
				if (res && typeof (res as Promise<void>).then === "function") {
					void (res as Promise<void>).catch((err) => this.replyError(envelope, err, `input:${type}`));
				}
			} catch (err) {
				this.replyError(envelope, err, `input:${type}`);
			}
		};
		this.on(BUS_CHANNEL.request, onRequest);
		const cleanup = () => {
			this.off(BUS_CHANNEL.request, onRequest);
			this.registeredInputTypes.get(type)?.delete(cleanup);
		};
		let set = this.registeredInputTypes.get(type);
		if (!set) {
			set = new Set();
			this.registeredInputTypes.set(type, set);
		}
		set.add(cleanup);
		return cleanup;
	}

	public onOutput<K extends PlayerOutput["type"]>(
		type: K,
		handler: (event: Extract<PlayerOutput, { type: K }>) => void,
	): () => void {
		return this.addFlatListener(this.outputListeners, type, handler as any);
	}

	public request<T extends DistributiveOmit<PlayerInput, "playerId">>(
		playerId: string,
		input: T,
		options: PlayerRequestOptions<T["type"]> = {},
	): Promise<PlayerRequestReply<T["type"]>["success"]> {
		const routingId = this.resolvePlayerId(playerId);
		const fullInput = { ...input, playerId: routingId } as unknown as PlayerInput;
		if (this.disposed) {
			return Promise.reject(
				new BusRequestError("disposed", fullInput.type, `Bus is disposed; cannot request "${fullInput.type}"`),
			);
		}
		if (!fullInput.requestId) {
			return Promise.reject(new BusRequestError("unhandled", fullInput.type, `Input "${fullInput.type}" has no requestId`));
		}
		return this.dispatch<PlayerInput, PlayerRequestReply<T["type"]>["success"]>(routingId, fullInput.type, fullInput, {
			requestId: fullInput.requestId,
			timeoutMs: options.timeoutMs,
			ackTimeoutMs: options.ackTimeoutMs,
			signal: options.signal,
			kind: "request",
			onProgress: options.onProgress as ((progress: unknown) => void) | undefined,
		});
	}

	// ---------------------------------------------------------------------
	// RPC: routed through the EventEmitter pool (`bus.on(BUS_CHANNEL.request)`)
	// ---------------------------------------------------------------------
	public requestRpc<K extends keyof PlayerRpcMap>(
		playerId: string,
		type: K,
		request: PlayerRpcMap[K]["request"],
		options?: BusRpcOptions,
	): Promise<PlayerRpcMap[K]["response"]>;
	public requestRpc<TRequest, TResponse>(
		playerId: string,
		type: string,
		request: TRequest,
		options?: BusRpcOptions,
	): Promise<TResponse>;
	public requestRpc<TRequest, TResponse>(
		playerId: string,
		type: string,
		request: TRequest,
		options: BusRpcOptions = {},
	): Promise<TResponse> {
		const run = () =>
			this.dispatch<TRequest, TResponse>(playerId, type, request, {
				timeoutMs: options.timeoutMs,
				ackTimeoutMs: options.ackTimeoutMs,
				signal: options.signal,
				kind: "rpc",
			});
		if (this.latencyTrace?.enabled) return this.latencyTrace.measureAsync("rpc", type, run);
		return run();
	}

	/** Invoke a synchronous RPC through the pool without holding direct controller references. */
	public requestRpcSync<K extends keyof PlayerRpcMap>(
		playerId: string,
		type: K,
		request: PlayerRpcMap[K]["request"],
	): PlayerRpcMap[K]["response"];
	public requestRpcSync<TRequest, TResponse>(playerId: string, type: string, request: TRequest): TResponse;
	public requestRpcSync<TRequest, TResponse>(playerId: string, type: string, request: TRequest): TResponse {
		const operation = () => this.dispatchSync<TRequest, TResponse>(playerId, type, request, { kind: "rpc" });
		if (this.latencyTrace?.enabled) return this.latencyTrace.measure("rpc", type, operation);
		return operation();
	}

	public hasRpc(type: string): boolean {
		return (this.registeredRpcTypes.get(type)?.size ?? 0) > 0;
	}

	/** Registers a controller RPC listener on the Bus pool. Replacing an existing type removes the prior listener for that type. */
	public registerRpc<TRequest, TResponse>(
		type: string,
		handler: RpcHandler<TRequest, TResponse>,
		controllerName = `rpc:${type}`,
	): () => void {
		if (this.disposed) return () => undefined;
		const existing = this.registeredRpcTypes.get(type);
		if (existing) {
			for (const unsub of [...existing]) unsub();
			existing.clear();
		}
		const onRequest = (envelope: BusPoolRequest<TRequest>) => {
			if (this.disposed || envelope.type !== type) return;
			if (envelope.kind && envelope.kind !== "rpc") return;
			this.ack(envelope, controllerName);
			const context: BusRpcContext = {
				playerId: envelope.playerId,
				requestId: envelope.requestId,
				signal: envelope.signal,
				timestamp: envelope.timestamp,
			};
			try {
				const value = handler(envelope.payload, context);
				if (value && typeof (value as Promise<TResponse>).then === "function") {
					(value as Promise<TResponse>).then(
						(res) => this.replyResult(envelope, res, controllerName),
						(err) => this.replyError(envelope, err, controllerName),
					);
				} else {
					this.replyResult(envelope, value, controllerName);
				}
			} catch (err) {
				this.replyError(envelope, err, controllerName);
			}
		};
		this.on(BUS_CHANNEL.request, onRequest);
		const cleanup = () => {
			this.off(BUS_CHANNEL.request, onRequest);
			this.registeredRpcTypes.get(type)?.delete(cleanup);
		};
		let set = this.registeredRpcTypes.get(type);
		if (!set) {
			set = new Set();
			this.registeredRpcTypes.set(type, set);
		}
		set.add(cleanup);
		return cleanup;
	}

	// ---------------------------------------------------------------------
	// Actions: broadcast onto the pool; every listening controller that
	// handles the action acks and completes back onto the Bus.
	// ---------------------------------------------------------------------
	public action(playerId: string, action: PlayerAction, context?: Partial<PlayerActionExecutionContext>): Promise<void> {
		if (this.disposed) return Promise.resolve();
		const routingId = this.resolvePlayerId(playerId);
		const requestId = context?.requestId ?? action.requestId ?? createPlayerRequestId();
		const execution: PlayerActionExecutionContext = {
			playerId: routingId,
			signal: context?.signal ?? action.signal ?? new AbortController().signal,
			priority: context?.priority ?? action.priority ?? PlayerActionPriority.NORMAL,
			requestId,
			sessionId: context?.sessionId,
			source: context?.source,
			timestamp: context?.timestamp ?? Date.now(),
		};

		const run = () =>
			new Promise<void>((resolve, reject) => {
				const actionType = `action:${action.type}`;
				const ackedControllers = new Set<string>();
				let settledCount = 0;
				let done = false;
				let firstError: unknown;

				const cleanup = () => {
					this.off(BUS_CHANNEL.ack, onAck);
					this.off(BUS_CHANNEL.result, onResult);
					this.off(BUS_CHANNEL.error, onError);
				};

				const finishIfReady = () => {
					if (done) return;
					if (settledCount >= ackedControllers.size) {
						done = true;
						cleanup();
						this.emitStatus({
							phase: firstError ? "error" : "result",
							requestId,
							playerId: routingId,
							type: actionType,
							message: firstError instanceof Error ? firstError.message : undefined,
							durationMs: Date.now() - (execution.timestamp ?? Date.now()),
							timestamp: Date.now(),
						});
						if (firstError !== undefined) reject(firstError);
						else resolve();
					}
				};

				const onAck = (event: BusPoolAck) => {
					if (event.requestId !== requestId || event.type !== actionType) return;
					ackedControllers.add(event.controller);
				};
				const onResult = (event: BusPoolResult) => {
					if (event.requestId !== requestId || event.type !== actionType) return;
					if (event.controller && !ackedControllers.has(event.controller)) return;
					settledCount += 1;
					finishIfReady();
				};
				const onError = (event: BusPoolError) => {
					if (event.requestId !== requestId || event.type !== actionType) return;
					if (event.controller && !ackedControllers.has(event.controller)) return;
					if (firstError === undefined) firstError = event.error;
					settledCount += 1;
					finishIfReady();
				};

				this.on(BUS_CHANNEL.ack, onAck);
				this.on(BUS_CHANNEL.result, onResult);
				this.on(BUS_CHANNEL.error, onError);

				this.emitStatus({
					phase: "request",
					requestId,
					playerId: routingId,
					type: actionType,
					timestamp: Date.now(),
				});

				this.emit(BUS_CHANNEL.request, {
					requestId,
					playerId: routingId,
					type: actionType,
					payload: { action, context: execution },
					timestamp: execution.timestamp ?? Date.now(),
					signal: execution.signal,
					kind: "action",
				} satisfies BusPoolRequest<{ action: PlayerAction; context: PlayerActionExecutionContext }>);

				if (ackedControllers.size === 0 || settledCount >= ackedControllers.size) {
					finishIfReady();
				}
			});

		if (this.latencyTrace?.enabled) return this.latencyTrace.measureAsync("action", action.type, run);
		return run();
	}

	/** Registered once by a shared (singleton) controller, never per player. */
	public onAction(
		handler: (action: PlayerAction, context: PlayerActionExecutionContext) => void | Promise<void>,
		controllerName = "action:listener",
	): () => void {
		const listenerId = `${controllerName}#${++this.actionListenerSeq}`;
		const onRequest = (envelope: BusPoolRequest<{ action: PlayerAction; context: PlayerActionExecutionContext }>) => {
			if (this.disposed || envelope.kind !== "action") return;
			this.ack(envelope, listenerId);
			try {
				const res = handler(envelope.payload.action, envelope.payload.context);
				if (res && typeof (res as Promise<void>).then === "function") {
					(res as Promise<void>).then(
						() => this.replyResult(envelope, undefined, listenerId),
						(err) => this.replyError(envelope, err, listenerId),
					);
				} else {
					this.replyResult(envelope, undefined, listenerId);
				}
			} catch (err) {
				this.replyError(envelope, err, listenerId);
			}
		};
		this.on(BUS_CHANNEL.request, onRequest);
		return () => this.off(BUS_CHANNEL.request, onRequest);
	}

	// ---------------------------------------------------------------------
	// Events: scoped per (type, playerId) AND emitted onto BUS_CHANNEL.event
	// so Player / controllers can subscribe via `bus.on(...)`.
	// ---------------------------------------------------------------------
	public event<K extends PlayerEventType>(playerId: string, event: Extract<PlayerEvent, { type: K }>): void {
		playerId = this.resolvePlayerId(playerId);
		if (this.disposed) return;
		this.dispatchScoped(this.eventListeners, event.type, playerId, event);
		this.emit(BUS_CHANNEL.event, { playerId, event });
	}
	public publish<K extends PlayerEventType>(playerId: string, type: K, ...args: PlayerEventArgsMap[K]): void {
		this.event(playerId, this.toEvent(type, args));
	}
	public subscribe<K extends PlayerEventType>(
		playerId: string,
		type: K,
		listener: (event: Extract<PlayerEvent, { type: K }>) => void,
	): () => void {
		return this.addScopedListener(this.eventListeners, type, this.resolvePlayerId(playerId), listener as any);
	}

	// ---------------------------------------------------------------------
	// Queries: routed through the pool (`bus.on(BUS_CHANNEL.request)`)
	// ---------------------------------------------------------------------
	/** Registered once by a shared (singleton) controller, never per player. */
	public registerQuery<K extends PlayerQuery>(
		query: K,
		handler: PlayerQueryHandler<K>,
		controllerName = `query:${query}`,
	): () => void {
		if (this.disposed) return () => undefined;
		const onRequest = (envelope: BusPoolRequest<{ playerId: string }>) => {
			if (this.disposed || envelope.kind !== "query" || envelope.type !== query) return;
			const inflight = this.inFlightRequests.get(envelope.requestId);
			if (inflight?.acked) return;
			this.ack(envelope, controllerName);
			try {
				const value = handler(envelope.playerId);
				if (value && typeof (value as Promise<PlayerQueryMap[K]>).then === "function") {
					(value as Promise<PlayerQueryMap[K]>).then(
						(res) => this.replyResult(envelope, res, controllerName),
						(err) => this.replyError(envelope, err, controllerName),
					);
				} else {
					this.replyResult(envelope, value, controllerName);
				}
			} catch (err) {
				this.replyError(envelope, err, controllerName);
			}
		};
		this.on(BUS_CHANNEL.request, onRequest);
		const cleanup = () => {
			this.off(BUS_CHANNEL.request, onRequest);
			this.registeredQueryTypes.get(query)?.delete(cleanup);
		};
		let set = this.registeredQueryTypes.get(query);
		if (!set) {
			set = new Set();
			this.registeredQueryTypes.set(query, set);
		}
		set.add(cleanup);
		return cleanup;
	}

	public query<K extends PlayerQuery>(playerId: string, query: K): Promise<PlayerQueryMap[K]> {
		if (this.disposed) return Promise.resolve(undefined as any);
		const operation = () =>
			this.dispatch<{ playerId: string }, PlayerQueryMap[K]>(playerId, query, { playerId }, { kind: "query" }).catch((err) => {
				if (err instanceof BusRequestError && err.reason === "unhandled") return undefined as any;
				throw err;
			});
		if (this.latencyTrace?.enabled) return this.latencyTrace.measureAsync("query", query, operation);
		return operation();
	}

	public querySync<K extends PlayerQuery>(playerId: string, query: K): PlayerQueryMap[K] {
		if (this.disposed) return undefined as any;
		const operation = () =>
			this.dispatchSync<{ playerId: string }, PlayerQueryMap[K]>(
				playerId,
				query,
				{ playerId },
				{ kind: "query", allowUnhandled: true },
			);
		if (this.latencyTrace?.enabled) return this.latencyTrace.measure("query", query, operation);
		return operation();
	}

	/** Drop a player's event subscriptions. Shared, global controller registrations
	 * are untouched — controllers detach through GlobalControllerRegistry first. */
	public disposePlayer(playerId: string): void {
		playerId = this.resolvePlayerId(playerId);
		for (const byPlayer of this.eventListeners.values()) byPlayer.delete(playerId);
		for (const [alias, routingId] of this.playerIdAliases) {
			if (routingId === playerId) this.playerIdAliases.delete(alias);
		}
	}

	public clear(): void {
		for (const cancel of [...this.pendingRequests]) cancel();
		this.pendingRequests.clear();
		this.inFlightRequests.clear();
		this.outputListeners.clear();
		this.eventListeners.clear();
		this.playerIdAliases.clear();
		for (const set of this.registeredRpcTypes.values()) set.clear();
		this.registeredRpcTypes.clear();
		for (const set of this.registeredInputTypes.values()) set.clear();
		this.registeredInputTypes.clear();
		for (const set of this.registeredQueryTypes.values()) set.clear();
		this.registeredQueryTypes.clear();
		this.removeAllListeners();
	}
	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clear();
	}

	private toEvent<K extends PlayerEventType>(type: K, args: PlayerEventArgsMap[K]): Extract<PlayerEvent, { type: K }> {
		switch (type) {
			case BUS_EVENT.initialized:
			case BUS_EVENT.ready:
			case BUS_EVENT.destroyed:
			case BUS_EVENT.preloadCancelled:
				return { type } as any;
			case BUS_EVENT.trackLoading:
			case BUS_EVENT.trackLoaded:
			case BUS_EVENT.trackStarted:
			case BUS_EVENT.trackEnd:
			case BUS_EVENT.streamAborted:
			case BUS_EVENT.playbackStateChanged:
			case BUS_EVENT.playbackSessionCreated:
			case BUS_EVENT.recoveryStarted:
			case BUS_EVENT.recoveryFailed:
				return { type, session: args[0] } as any;
			case BUS_EVENT.trackError:
				return { type, session: args[0], error: args[1] } as any;
			case BUS_EVENT.stuckDetected:
				return { type, session: args[0], reason: args[1] } as any;
			case BUS_EVENT.trackRequested:
				return { type, track: args[0], session: args[1] } as any;
			case BUS_EVENT.queueChanged:
				return { type, queue: args[0] } as any;
			case BUS_EVENT.volumeRequested:
				return { type, volume: args[0], oldVolume: args[1], newVolume: args[2] } as any;
			case BUS_EVENT.stateChanged:
				return { type, oldState: args[0], newState: args[1] } as any;
			case BUS_EVENT.preloadStateChanged:
				return { type, state: args[0] } as any;
			case BUS_EVENT.preloadPromoted:
				return { type, track: args[0] } as any;
			case BUS_EVENT.queueEnd:
			case BUS_EVENT.playerStop:
			case BUS_EVENT.filtersCleared:
				return { type } as any;
			case BUS_EVENT.willPlay:
				return { type, track: args[0], upcomingTracks: args[1], relatedTracks: args[2] } as any;
			case BUS_EVENT.queueAdd:
				return { type, track: args[0] } as any;
			case BUS_EVENT.queueAddList:
				return { type, tracks: args[0] } as any;
			case BUS_EVENT.queueRemove:
				return { type, track: args[0], index: args[1] } as any;
			case BUS_EVENT.playerPause:
			case BUS_EVENT.playerResume:
				return { type, track: args[0] } as any;
			case BUS_EVENT.seek:
				return { type, track: args[0], position: args[1] } as any;
			case BUS_EVENT.filterApplied:
			case BUS_EVENT.filterRemoved:
				return { type, filter: args[0] } as any;
			case BUS_EVENT.streamError:
				return { type, error: args[0], track: args[1] } as any;
			case BUS_EVENT.forwardModeStart:
				return { type, leader: args[0] } as any;
			case BUS_EVENT.forwardModeEnd:
				return { type, leader: args[0], reason: args[1] } as any;
			default:
				return { type } as any;
		}
	}
	private addFlatListener<T extends string, E>(
		map: Map<T, Set<(event: E) => any>>,
		type: T,
		handler: (event: E) => any,
	): () => void {
		let listeners = map.get(type);
		if (!listeners) {
			listeners = new Set();
			map.set(type, listeners);
		}
		listeners.add(handler);
		return () => listeners?.delete(handler);
	}
	private dispatchFlat<T extends string, E>(map: Map<T, Set<(event: E) => any>>, type: T, event: E): void {
		for (const listener of map.get(type) ?? []) void listener(event);
	}
	private addScopedListener<T extends string, E>(
		map: Map<T, Map<string, Set<(event: E) => any>>>,
		type: T,
		playerId: string,
		handler: (event: E) => any,
	): () => void {
		let byPlayer = map.get(type);
		if (!byPlayer) {
			byPlayer = new Map();
			map.set(type, byPlayer);
		}
		let listeners = byPlayer.get(playerId);
		if (!listeners) {
			listeners = new Set();
			byPlayer.set(playerId, listeners);
		}
		listeners.add(handler);
		return () => listeners?.delete(handler);
	}
	private dispatchScoped<T extends string, E>(
		map: Map<T, Map<string, Set<(event: E) => any>>>,
		type: T,
		playerId: string,
		event: E,
	): void {
		for (const listener of map.get(type)?.get(playerId) ?? []) void listener(event);
	}
}

export const createPlayerRequestId = (): PlayerRequestId => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
export const createPlayerSessionId = (): PlayerSessionId => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
