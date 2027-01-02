import type { Bus, ExecContext } from "../bus";
import { normalizeStreamInfo } from "../utils/streaminfo";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { SearchResult, SourcePlugin, SourcePluginLike, StreamInfo, Track } from "../types";
import type { PlayFlowState } from "./types";

interface RegisteredPlugin {
	plugin: SourcePlugin;
	playerId?: string;
	unregs: Array<() => void>;
}

function destroyLateStream(raw: StreamInfo | undefined): void {
	if (!raw) return;
	try {
		void raw.destroy?.();
	} catch {}
	try {
		if (raw.stream && !raw.stream.destroyed) raw.stream.destroy();
	} catch {}
}

function instantiatePlugin(input: SourcePluginLike): SourcePlugin {
	if (typeof input === "function") {
		return new input();
	}
	return input;
}

function matchesPluginFilter(pluginName: string, filter?: string | string[]): boolean {
	if (!filter) return true;
	const names = Array.isArray(filter) ? filter : [filter];
	if (names.length === 0) return true;
	const lower = pluginName.toLowerCase();
	return names.some((n) => n.toLowerCase() === lower);
}

/**
 * Adapts `SourcePlugin` / `BasePlugin` instances onto the `Bus` (`search.resolve`, `stream.get`, `related.get`).
 */
export class PluginController {
	private readonly managerPlugins: RegisteredPlugin[] = [];
	private readonly playerPlugins = new Map<string, RegisteredPlugin[]>();
	private readonly searchCache = new Map<string, SearchResult>();
	private orderCounter = 10_000;

	public constructor(private readonly bus: Bus) {
		this.registerExecs();
	}

	public addPlugin(pluginLike: SourcePluginLike, playerId?: string): SourcePlugin {
		const plugin = instantiatePlugin(pluginLike);
		const list = playerId ? this.getOrCreatePlayerList(playerId) : this.managerPlugins;
		const existing = list.find((item) => item.plugin === plugin || item.plugin.name === plugin.name);
		if (existing) return existing.plugin;

		const regPriority = (typeof plugin.priority === "number" ? plugin.priority : 0) * 1000 + this.orderCounter--;
		const entry: RegisteredPlugin = { plugin, playerId, unregs: [] };

		const scopeMatches = (ctx: ExecContext<any>) => !entry.playerId || ctx.playerId === entry.playerId;

		const pluginOwner = `plugin:${plugin.name}`;
		entry.unregs.push(
			this.bus.register(
				pluginOwner,
				"search.resolve",
				async (ctx: ExecContext<PlayFlowState | { query?: string; requestedBy?: any; options?: any }>) => {
					const query = typeof ctx.input?.query === "string" ? ctx.input.query : "";
					if (!query) return undefined;
					const requestedBy = (ctx.input as any)?.requestedBy ?? (ctx.input as any)?.options?.requestedBy;
					const requesterId = typeof requestedBy === "string" ? requestedBy : ((requestedBy as any)?.id ?? "unknown");
					const cacheKey = `${plugin.name}:${query}`;
					let res = this.searchCache.get(cacheKey);
					if (res) {
						this.bus.logLine("debug", `[${pluginOwner}] search.resolve cache hit for "${query}" (${res.tracks.length} tracks)`);
					} else {
						this.bus.logLine("debug", `[${pluginOwner}] search.resolve calling plugin.search("${query}")`);
						res = await plugin.search(query, requesterId, ctx.signal);
						if (res && Array.isArray(res.tracks) && res.tracks.length > 0) {
							this.searchCache.set(cacheKey, res);
						}
					}
					if (!res || !Array.isArray(res.tracks) || res.tracks.length === 0) return undefined;
					const tracks = res.tracks.map((t) => (requestedBy !== undefined ? { ...t, requestedBy } : { ...t }));
					return { ...res, tracks, source: res.source ?? plugin.name };
				},
				{
					id: `plugin:${plugin.name}${playerId ? `@${playerId}` : ""}:search`,
					stage: "main",
					priority: regPriority,
					optional: true,
					when: (ctx) => {
						if (!scopeMatches(ctx)) return false;
						const q = typeof ctx.input?.query === "string" ? ctx.input.query : "";
						if (!q) return false;
						if (!matchesPluginFilter(plugin.name, ctx.input?.options?.plugin)) return false;
						return typeof plugin.canHandle === "function" ? plugin.canHandle(q) : true;
					},
				},
			),
		);

		entry.unregs.push(
			this.bus.register(
				pluginOwner,
				"stream.get",
				async (ctx: ExecContext<PlayFlowState | { track?: Track; quality?: string }>) => {
					const track = ctx.input?.track;
					if (!track) return undefined;
					const quality =
						(ctx.input as any)?.quality ??
						(ctx.input as any)?.options?.quality ??
						(ctx.input as any)?.player?.options?.quality ??
						PLAYER_DEFAULTS.quality;
					let raw: StreamInfo | undefined;
					try {
						this.bus.logLine("debug", `[${pluginOwner}] stream.get calling plugin.getStream("${track.title}")`);
						raw = await plugin.getStream(track, ctx.signal, { quality });
					} catch (err) {
						if (ctx.signal?.aborted) throw err;
						if (typeof plugin.getFallback === "function") {
							this.bus.logLine(
								"debug",
								`[${pluginOwner}] ` +
									`stream.get failed (${err instanceof Error ? err.message : String(err)}), trying getFallback("${track.title}")`,
							);
							raw = await plugin.getFallback(track, ctx.signal, { quality });
						} else {
							throw err;
						}
					}
					if (ctx.signal?.aborted) {
						destroyLateStream(raw);
						return undefined;
					}
					if (!raw || (!raw.stream && !raw.url && !raw.handle)) return undefined;
					return normalizeStreamInfo(track, raw);
				},
				{
					id: `plugin:${plugin.name}${playerId ? `@${playerId}` : ""}:stream`,
					stage: "main",
					priority: regPriority,
					optional: true,
					when: (ctx) => {
						if (!scopeMatches(ctx)) return false;
						const track = ctx.input?.track as Track | undefined;
						if (!track) return false;
						if (track.source && track.source.toLowerCase() === plugin.name.toLowerCase()) return true;
						return Boolean(track.url && typeof plugin.canHandle === "function" && plugin.canHandle(track.url));
					},
				},
			),
		);

		if (typeof plugin.getVideo === "function") {
			entry.unregs.push(
				this.bus.register(
					pluginOwner,
					"video.get",
					async (ctx: ExecContext<PlayFlowState | { track?: Track }>) => {
						const track = ctx.input?.track;
						if (!track) return undefined;
						const raw = await plugin.getVideo!(track, ctx.signal);
						if (ctx.signal?.aborted) {
							destroyLateStream(raw);
							return undefined;
						}
						if (!raw || (!raw.stream && !raw.url && !raw.handle)) return undefined;
						return normalizeStreamInfo(track, raw);
					},
					{
						id: `plugin:${plugin.name}${playerId ? `@${playerId}` : ""}:video`,
						stage: "main",
						priority: regPriority,
						optional: true,
						when: (ctx) => {
							if (!scopeMatches(ctx)) return false;
							const track = ctx.input?.track as Track | undefined;
							if (!track) return false;
							if (track.source && track.source.toLowerCase() === plugin.name.toLowerCase()) return true;
							return Boolean(track.url && typeof plugin.canHandle === "function" && plugin.canHandle(track.url));
						},
					},
				),
			);
		}

		if (typeof plugin.getRelatedTracks === "function") {
			entry.unregs.push(
				this.bus.register(
					pluginOwner,
					"related.get",
					async (ctx: ExecContext<PlayFlowState>) => {
						const track = ctx.input?.track;
						if (!track) return [];
						this.bus.logLine("debug", `[${pluginOwner}] related.get calling plugin.getRelatedTracks("${track.title}")`);
						const related = await plugin.getRelatedTracks!(track, { limit: 10 });
						const count = Array.isArray(related) ? related.length : 0;
						this.bus.logLine("debug", `[${pluginOwner}] related.get returned ${count} tracks for "${track.title}"`);
						return Array.isArray(related) ? related : [];
					},
					{
						id: `plugin:${plugin.name}${playerId ? `@${playerId}` : ""}:related`,
						stage: "main",
						priority: regPriority,
						optional: true,
						when: (ctx) => {
							if (!scopeMatches(ctx)) return false;
							const track = ctx.input?.track as Track | undefined;
							if (!track) return false;
							if (track.source && track.source.toLowerCase() === plugin.name.toLowerCase()) return true;
							return Boolean(track.url && plugin.canHandle(track.url));
						},
					},
				),
			);
		}

		list.push(entry);
		return plugin;
	}

	public removePlugin(nameOrPlugin: string | SourcePlugin, playerId?: string): boolean {
		const name = typeof nameOrPlugin === "string" ? nameOrPlugin : nameOrPlugin.name;
		const list = playerId ? this.playerPlugins.get(playerId) : this.managerPlugins;
		if (!list) return false;
		const idx = list.findIndex((item) => item.plugin.name === name || item.plugin === nameOrPlugin);
		if (idx === -1) return false;
		const [removed] = list.splice(idx, 1);
		for (const unreg of removed.unregs) unreg();
		return true;
	}

	public listPlugins(playerId?: string): SourcePlugin[] {
		const base = this.managerPlugins.map((e) => e.plugin);
		if (!playerId) return base;
		const scoped = (this.playerPlugins.get(playerId) ?? []).map((e) => e.plugin);
		return [...scoped, ...base];
	}

	public detach(playerId: string): void {
		const list = this.playerPlugins.get(playerId);
		if (!list) return;
		for (const entry of list) {
			for (const unreg of entry.unregs) unreg();
		}
		this.playerPlugins.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const list = this.playerPlugins.get(oldId);
		if (!list) return;
		for (const entry of list) entry.playerId = newId;
		this.playerPlugins.delete(oldId);
		this.playerPlugins.set(newId, list);
	}

	public dispose(): void {
		this.bus.unregOwner("PluginController");
		for (const entry of this.managerPlugins) {
			for (const unreg of entry.unregs) unreg();
		}
		this.managerPlugins.length = 0;
		for (const playerId of [...this.playerPlugins.keys()]) {
			this.detach(playerId);
		}
	}

	private getOrCreatePlayerList(playerId: string): RegisteredPlugin[] {
		let list = this.playerPlugins.get(playerId);
		if (!list) {
			list = [];
			this.playerPlugins.set(playerId, list);
		}
		return list;
	}

	private registerExecs(): void {
		this.bus.register("PluginController", "plugin.add", (ctx: ExecContext<{ plugin: SourcePluginLike; playerId?: string }>) => {
			return this.addPlugin(ctx.input.plugin, ctx.input.playerId ?? ctx.playerId);
		});
		this.bus.register(
			"PluginController",
			"plugin.remove",
			(ctx: ExecContext<{ plugin: string | SourcePlugin; playerId?: string }>) => {
				return this.removePlugin(ctx.input.plugin, ctx.input.playerId ?? ctx.playerId);
			},
		);
		this.bus.register("PluginController", "plugin.list", (ctx: ExecContext<{ playerId?: string }>) => {
			return this.listPlugins(ctx.input?.playerId ?? ctx.playerId);
		});
	}
}
