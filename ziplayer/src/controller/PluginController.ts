import type { Bus } from "../structures/Bus";
import { playerDataMap } from "../structures/PlayerDataRegistry";
import { PluginManager } from "../plugins";
import type { BasePlugin } from "../plugins/BasePlugin";
import type { PlayerManager } from "../structures/PlayerManager";
import type { StreamManager } from "../structures/StreamManager";
import type { SourcePlugin, SourcePluginLike, Track, StreamInfo, SearchResult } from "../types";
import type { PluginManagerOptions } from "../types";
import { normalizeStreamInfo } from "../types";
import { PLAYER_QUERY, PLAYER_RPC } from "../structures/BusContract";
import type { DebugLogger } from "../types";

/** Owns one shared PluginManager and routes its player-scoped runtime through attach/detach. */
export class PluginController {
	private readonly playerIds = new Set<string>();
	private readonly pluginManager: PluginManager;
	private readonly bus: Bus;
	private get playerPlugins(): Map<string, BasePlugin[]> {
		return playerDataMap(this.bus, "controller.plugin.list");
	}

	constructor(
		bus: Bus,
		owner?: PlayerManager,
		plugins: readonly SourcePluginLike[] = [],
		debug?: DebugLogger,
		options: Omit<PluginManagerOptions, "debug"> = {},
	) {
		this.bus = bus;
		this.pluginManager = new PluginManager(null, owner, { ...options, debug });
		for (const pluginOption of plugins) {
			try {
				let plugin: SourcePlugin | null = null;
				if (pluginOption && typeof pluginOption === "object") {
					plugin = pluginOption;
				} else if (typeof pluginOption === "function") {
					plugin = new pluginOption();
				}
				if (plugin) this.registerSharedPlugin(plugin);
				debug?.(`Registered plugin: ${pluginOption.name || "unnamed"}`);
			} catch (error) {
				debug?.("Failed to init plugin:", error);
			}
		}

		bus.registerQuery(PLAYER_QUERY.availablePlugins, (playerId) => this.manager(playerId)?.getAll(playerId) ?? []);
		bus.registerQuery(PLAYER_QUERY.pluginList, (playerId) => this.manager(playerId)?.getAll(playerId) ?? []);
		bus.registerRpc<Record<string, never> | undefined, BasePlugin[]>(
			PLAYER_RPC.pluginList,
			(_req, ctx) => this.manager(ctx.playerId)?.getAll(ctx.playerId) ?? [],
		);
		bus.registerRpc<{ name: string }, BasePlugin | undefined>(PLAYER_RPC.pluginGet, ({ name }, ctx) =>
			this.manager(ctx.playerId)?.get(name, ctx.playerId),
		);
		bus.registerRpc<{ plugin: BasePlugin }, void>(PLAYER_RPC.pluginAdd, ({ plugin }, ctx) =>
			this.registerPlugin(ctx.playerId, plugin),
		);
		bus.registerRpc<{ name: string }, boolean>(
			PLAYER_RPC.pluginRemove,
			({ name }, ctx) => this.manager(ctx.playerId)?.unregisterPlayerPlugin(ctx.playerId, name) ?? false,
		);
		bus.registerRpc<void, void>(PLAYER_RPC.pluginClear, (_req, ctx) =>
			this.manager(ctx.playerId)?.clearPlayerPlugins(ctx.playerId),
		);
		bus.registerRpc<void, object>(PLAYER_RPC.pluginStats, (_req, ctx) => {
			const manager = this.manager(ctx.playerId);
			if (!manager) throw new Error("PluginController has no manager for this player");
			return manager.getStats(ctx.playerId);
		});
		bus.registerRpc<{ track: Track; history?: Track[] }, Track[]>(
			PLAYER_RPC.pluginRelatedTracks,
			async ({ track, history }, ctx) => {
				const result = await this.manager(ctx.playerId)?.getRelatedTracks(track, { history, playerId: ctx.playerId });
				return result ?? [];
			},
		);
		bus.registerRpc<{ plugin?: string | string[]; query: string; requestedBy?: string }, SearchResult | null>(
			PLAYER_RPC.pluginSearch,
			async ({ plugin, query, requestedBy }, ctx) => {
				const mgr = this.manager(ctx.playerId);
				if (!mgr) return null;
				return mgr.search(
					query,
					{ plugins: plugin, requestedBy: requestedBy ?? "Unknown", signal: ctx.signal, playerId: ctx.playerId },
					ctx.signal,
				);
			},
		);
		bus.registerRpc<{ plugin?: string; track: Track }, StreamInfo | null>(
			PLAYER_RPC.pluginGetStream,
			async ({ plugin, track }, ctx) => {
				const mgr = this.manager(ctx.playerId);
				if (!mgr) return null;
				if (plugin) {
					const p = mgr.get(plugin, ctx.playerId);
					if (p && typeof p.getStream === "function") {
						const raw = await p.getStream(track, ctx.signal);
						return raw ? normalizeStreamInfo(track, raw) : null;
					}
				}
				const info = await mgr.getStream(track, { context: { signal: ctx.signal, playerId: ctx.playerId } });
				return info ? normalizeStreamInfo(track, info) : null;
			},
		);
	}

	attach(playerId: string, streamManager: StreamManager, options: { extractorTimeout?: number } = {}): PluginManager {
		if (this.playerIds.has(playerId)) this.detach(playerId);
		this.pluginManager.attachPlayer(playerId, streamManager, options.extractorTimeout);
		this.playerIds.add(playerId);
		this.syncPlayerPlugins(playerId);
		return this.pluginManager;
	}
	registerPlugin(playerId: string, plugin: BasePlugin): void {
		const manager = this.manager(playerId);
		if (!manager) throw new Error(`PluginController has no manager for player "${playerId}"`);
		manager.registerPlayerPlugin(playerId, plugin);
		this.syncPlayerPlugins(playerId);
	}
	registerSharedPlugin(plugin: BasePlugin): void {
		this.pluginManager.register(plugin);
		for (const playerId of this.playerIds) this.syncPlayerPlugins(playerId);
	}
	unregisterSharedPlugin(name: string): boolean {
		const removed = this.pluginManager.unregister(name);
		for (const playerId of this.playerIds) this.syncPlayerPlugins(playerId);
		return removed;
	}
	getPlugins(): BasePlugin[] {
		return this.pluginManager.getAll();
	}
	getSharedManager(): PluginManager {
		return this.pluginManager;
	}
	detach(playerId: string): void {
		if (!this.playerIds.delete(playerId)) return;
		this.playerPlugins.delete(playerId);
		this.pluginManager.detachPlayer(playerId);
	}
	private syncPlayerPlugins(playerId: string): void {
		if (!this.playerIds.has(playerId)) return;
		this.playerPlugins.set(playerId, this.pluginManager.getAll(playerId));
	}
	public getManager(playerId: string): PluginManager | undefined {
		return this.playerIds.has(playerId) ? this.pluginManager : undefined;
	}
	public has(playerId: string): boolean {
		return this.playerIds.has(playerId);
	}
	dispose(): void {
		this.playerIds.clear();
		this.pluginManager.destroy();
	}
	private manager(playerId: string): PluginManager | undefined {
		return this.getManager(playerId);
	}
}
