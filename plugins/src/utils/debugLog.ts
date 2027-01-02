export type PluginDebugOption = boolean | ((message?: any, ...optionalParams: any[]) => any) | undefined;
export type PluginDebugLevel = "off" | "error" | "warn" | "info" | "debug" | "verbose";

/**
 * Builds a `(message?, ...args) => void` debug logger for a standalone plugin.
 *
 * Plugins (unlike extensions) are typically registered once and shared across
 * every guild's `Player`, so there is no single player-specific tracer to use.
 * This follows the standalone plugin convention: the legacy
 * `options.debug` flag just picks a default PRIORITY -
 *
 * - `true` (or a custom function) -> `"debug"` (visible by default)
 * - `false` / `undefined` -> `"verbose"` (hidden unless explicitly requested)
 *
 * Failure-looking messages are also surfaced even when the plugin's own
 * debug flag is off.
 */
export function createPluginDebugLogger(
	tag: string,
	debugOption: PluginDebugOption,
): (message?: any, ...optionalParams: any[]) => void {
	const customSink = typeof debugOption === "function" ? debugOption : undefined;
	const defaultLevel: PluginDebugLevel = customSink || debugOption ? "debug" : "verbose";
	const sink = customSink ?? ((message: string, ...args: any[]) => console.log(message, ...args));

	return (message?: any, ...optionalParams: any[]) => {
		const combined = [message, ...optionalParams]
			.map((value) => (value instanceof Error ? value.message : String(value)))
			.join(" ")
			.toLowerCase();
		const escalated = /\berror\b|failed|failure|⚠️|warning|denied/.test(combined);
		if (defaultLevel === "verbose" && !escalated) return;
		const text =
			message === undefined ? ""
			: typeof message === "string" ? message
			: String(message);
		sink(`[${tag}] ${text}`.trimEnd(), ...optionalParams);
	};
}
