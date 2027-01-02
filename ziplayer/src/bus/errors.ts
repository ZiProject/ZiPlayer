export type BusErrorCode = "HANDLER_ERROR" | "TIMEOUT" | "ABORTED" | "LANE_REPLACED" | "LANE_BUSY" | "NO_HANDLER" | "DISPOSED";

export interface BusExecErrorInit {
	execName: string;
	handlerId?: string;
	owner?: string;
	playerId?: string;
	cause?: unknown;
}

/** Brand used instead of `instanceof`, which breaks when the class is bundled twice (bus and flows entry points). */
const BRAND = Symbol.for("ziplayer.BusExecError");

/** Everything `bus.exec` rejects with. `cause` is the original error for `HANDLER_ERROR`. */
export class BusExecError extends Error {
	public readonly code: BusErrorCode;
	public readonly execName: string;
	public readonly handlerId?: string;
	public readonly owner?: string;
	public readonly playerId?: string;
	public readonly cause?: unknown;
	/** Set once the bus logged this error, so nested runs do not log it again. */
	public logged = false;
	public readonly [BRAND] = true;

	public constructor(code: BusErrorCode, message: string, init: BusExecErrorInit) {
		super(message);
		this.name = "BusExecError";
		this.code = code;
		this.execName = init.execName;
		this.handlerId = init.handlerId;
		this.owner = init.owner;
		this.playerId = init.playerId;
		this.cause = init.cause;
	}
}

export function isBusExecError(error: unknown, code?: BusErrorCode): error is BusExecError {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { [BRAND]?: boolean })[BRAND] === true &&
		(code === undefined || (error as BusExecError).code === code)
	);
}
