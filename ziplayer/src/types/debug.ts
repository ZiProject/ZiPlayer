/**
 * Priority levels for debug logging on `Player` / `PlayerManager`.
 * Lower priority = more severe / always shown.
 */
export type PlayerDebugLevel = "off" | "error" | "warn" | "info" | "debug" | "verbose" | "time";

/**
 * Debug log sink function.
 * Kept variadic so controllers, plugins, and extensions can forward extra args through untouched.
 */
export type DebugLogger = (message?: any, ...args: any[]) => void;

export interface PlayerEventTraceInfo {
	sequence: number;
	fingerprint: string;
}
