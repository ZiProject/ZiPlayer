import type { Bus } from "../bus";
import { PREDEFINED_FILTERS, type AudioFilter } from "../types/filter";

const ALLOWED_FILTERS = new Set([
	"bass",
	"treble",
	"equalizer",
	"volume",
	"aecho",
	"atempo",
	"asetrate",
	"tremolo",
	"vibrato",
	"loudnorm",
	"highpass",
	"lowpass",
	"aresample",
	"stereotools",
]);

export function isSafeCustomFilter(f: string): boolean {
	if (!f || f.length > 1000 || /[\\'"\u0000-\u001f]/.test(f)) return false;
	return f.split(/[,;]/).every((p) =>
		ALLOWED_FILTERS.has(
			p
				.replace(/^\s*\[[^\]]*\]/, "")
				.split("=")[0]
				.trim()
				.toLowerCase(),
		),
	);
}

function resolveFilterInput(filter: string | AudioFilter): AudioFilter | null {
	if (typeof filter === "string") {
		const predefined = (PREDEFINED_FILTERS as Record<string, AudioFilter>)[filter];
		return predefined ? { ...predefined } : null;
	}
	if (!filter || typeof filter.name !== "string" || typeof filter.ffmpegFilter !== "string") return null;
	if (!isSafeCustomFilter(filter.ffmpegFilter)) {
		throw new Error(`Unsafe custom filter expression: ${filter.ffmpegFilter}`);
	}
	return { ...filter };
}

export type FilterAction = "add" | "remove" | "set" | "clear";
export type FilterRunner = (action: FilterAction, extra: Record<string, unknown>, apply: boolean) => Promise<AudioFilter[]>;
type ApplyOptions = { apply?: boolean };

/**
 * Audio filters of one player.
 *
 * `add` / `remove` / `set` / `clear` run the `filter.apply` flow (bound by the player), which rebuilds the stream.
 * The `*Now` methods only change the set and are what `StreamController` runs for the `filter.*` bus calls.
 */
export class PlayerFilter {
	private list: AudioFilter[] = [];
	private runner?: FilterRunner;

	public constructor(
		protected readonly bus: Bus,
		/** Updated by `StreamController.rekey()`. */
		public playerId: string,
		initial: (string | AudioFilter)[] = [],
	) {
		this.list = this.resolveAll(initial);
	}

	public bind(runner: FilterRunner): this {
		this.runner = runner;
		return this;
	}

	public get active(): AudioFilter[] {
		return this.list.map((f) => ({ ...f }));
	}
	public get size(): number {
		return this.list.length;
	}
	public get isEmpty(): boolean {
		return this.list.length === 0;
	}
	/** The ffmpeg `-af` string built from the active filters. */
	public get string(): string {
		return this.list
			.map((f) => f.ffmpegFilter)
			.filter(Boolean)
			.join(",");
	}
	public has = (name: string): boolean => this.list.some((f) => f.name === name);
	public get = (name: string): AudioFilter | undefined => this.active.find((f) => f.name === name);
	/** Names of the predefined filters. */
	public available = (): string[] => Object.keys(PREDEFINED_FILTERS);

	/** `apply: false` only changes the set (heard from the next track / seek). */
	public add = (filter: string | AudioFilter, options: ApplyOptions = {}) => this.run("add", { filter }, options);
	public remove = (name: string, options: ApplyOptions = {}) => this.run("remove", { name }, options);
	public set = (filters: Array<string | AudioFilter>, options: ApplyOptions = {}) => this.run("set", { filters }, options);
	public clear = (options: ApplyOptions = {}) => this.run("clear", {}, options);
	public toggle = (filter: string | AudioFilter, options: ApplyOptions = {}) => {
		const name = typeof filter === "string" ? filter : filter.name;
		return this.has(name) ? this.remove(name, options) : this.add(filter, options);
	};

	public setNow(filters: (string | AudioFilter)[]): AudioFilter[] {
		this.list = this.resolveAll(filters);
		this.changed({ filters: this.active, action: "set" });
		return this.active;
	}

	public addNow(filter: string | AudioFilter): AudioFilter[] {
		const resolved = resolveFilterInput(filter);
		if (resolved && !this.has(resolved.name)) {
			this.list.push(resolved);
			this.changed({ filters: this.active, filter: resolved, action: "add" });
		}
		return this.active;
	}

	public removeNow(name: string): AudioFilter[] {
		const index = this.list.findIndex((f) => f.name === name);
		if (index !== -1) {
			const [removed] = this.list.splice(index, 1);
			this.changed({ filters: this.active, filter: removed, action: "remove" });
		}
		return this.active;
	}

	public clearNow(): AudioFilter[] {
		if (this.list.length > 0) {
			this.list = [];
			this.changed({ filters: [], action: "clear" });
		}
		return [];
	}

	private run(action: FilterAction, extra: Record<string, unknown>, options: ApplyOptions): Promise<AudioFilter[]> {
		if (!this.runner) return Promise.reject(new Error("PlayerFilter is not bound to a player"));
		return this.runner(action, extra, options.apply !== false);
	}

	private changed(payload: Record<string, unknown>): void {
		this.bus.emit(this.playerId, "filter.changed", payload, "StreamController");
	}

	private resolveAll(filters: (string | AudioFilter)[]): AudioFilter[] {
		const result: AudioFilter[] = [];
		for (const input of filters) {
			const resolved = resolveFilterInput(input);
			if (resolved && !result.some((f) => f.name === resolved.name)) result.push(resolved);
		}
		return result;
	}
}
