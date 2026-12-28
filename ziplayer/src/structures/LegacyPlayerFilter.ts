import { PREDEFINED_FILTERS, type AudioFilter } from "../types/filter";
import type { Bus, BusOwner } from "../bus";
import { PlayerFilter } from "./PlayerFilter";

/** `PlayerFilter` plus the old API, kept until the next major. Delete this file to drop it. */
export class LegacyPlayerFilter extends PlayerFilter {
	private readonly warned = new Set<string>();

	public constructor(
		private readonly bus: Bus,
		owner: BusOwner,
		playerId: string,
		initial?: (string | AudioFilter)[],
	) {
		super(owner, playerId, initial);
	}

	private warn(api: string, replacement: string): void {
		if (this.warned.has(api)) return;
		this.warned.add(api);
		this.bus.logLine("warn", `[ZiPlayer] Deprecated: ${api} is deprecated. ${replacement}`);
	}

	/** @deprecated Use `player.filter.string` instead. */
	public getFilterString = (): string => {
		this.warn("player.filter.getFilterString()", "Use player.filter.string instead.");
		return this.string;
	};
	/** @deprecated Use `player.filter.active` instead. */
	public getActiveFilters = (): AudioFilter[] => {
		this.warn("player.filter.getActiveFilters()", "Use player.filter.active instead.");
		return this.active;
	};
	/** @deprecated Use `player.filter.has(name)` instead. */
	public hasFilter = (filterName: string): boolean => {
		this.warn("player.filter.hasFilter()", "Use player.filter.has(name) instead.");
		return this.has(filterName);
	};
	/** @deprecated Use `Object.values(PREDEFINED_FILTERS)` instead. */
	public getAvailableFilters = (): AudioFilter[] => {
		this.warn("player.filter.getAvailableFilters()", "Use Object.values(PREDEFINED_FILTERS) instead.");
		return Object.values(PREDEFINED_FILTERS);
	};
	/** @deprecated Filter `Object.values(PREDEFINED_FILTERS)` by `category` instead. */
	public getFiltersByCategory = (category: string): AudioFilter[] => {
		this.warn("player.filter.getFiltersByCategory()", "Filter Object.values(PREDEFINED_FILTERS) by category instead.");
		return Object.values(PREDEFINED_FILTERS).filter((filter) => filter.category === category);
	};
	/** @deprecated Use `player.filter.remove(name)` instead. */
	public removeFilter = async (filterName: string): Promise<boolean> => {
		this.warn("player.filter.removeFilter()", "Use player.filter.remove(name) instead.");
		if (!this.has(filterName)) return false;
		await this.remove(filterName);
		return true;
	};
	/** @deprecated Use `player.filter.clear()` instead. */
	public clearAll = async (): Promise<boolean> => {
		this.warn("player.filter.clearAll()", "Use player.filter.clear() instead.");
		await this.clear();
		return true;
	};
	/** @deprecated Use `player.filter.clear()` instead. */
	public clearFilters = async (): Promise<boolean> => {
		this.warn("player.filter.clearFilters()", "Use player.filter.clear() instead.");
		await this.clear();
		return true;
	};
}
