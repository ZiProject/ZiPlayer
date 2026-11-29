import { LRUCache } from "lru-cache";
import type { SearchResult, SearchRequest, SearchDebugResult } from "../types";
import type { TrackRequester } from "../types";
import type { PluginManager } from "../plugins";
import type { ExtensionManager } from "../extensions";
import type { Bus } from "../structures/Bus";
import { playerDataMap } from "../structures/PlayerDataRegistry";
import { PLAYER_RPC } from "../structures/BusContract";
import { getRequesterId, withTrackRequester } from "../utils/requester";
import { PLUGIN_SEARCH_CACHE_TTL_MS } from "../utils/constants";
import type { DebugLogger } from "../types";

interface SearchControllerOptions {
	pluginManager: PluginManager;
	extensionManager?: ExtensionManager;
	debug: DebugLogger;
	cacheEnabled?: boolean;
}

interface SearchState {
	options: SearchControllerOptions;
	lifecycleAbort: AbortController;
	disposed: boolean;
	cache: LRUCache<string, SearchResult>;
}

/** Shared search orchestration; player-specific options and cache live in each player's `data` Map. */
export class SearchController {
	private static readonly CACHE_TTL = PLUGIN_SEARCH_CACHE_TTL_MS;
	private get states(): Map<string, SearchState> {
		return playerDataMap(this.bus, "controller.search.states");
	}

	public constructor(private readonly bus: Bus) {
		bus.handle<SearchRequest, SearchResult>("SearchController", PLAYER_RPC.search, (request, context) =>
			this.search(context.playerId, request.query, request.requestedBy ?? "Unknown", context.signal, request.plugin),
		);
		bus.handle<{ query: string }, SearchResult | null>("SearchController", PLAYER_RPC.searchCacheGet, ({ query }, ctx) =>
			this.getCached(ctx.playerId, query),
		);
		bus.handle<{ query: string; result: SearchResult }, void>("SearchController", PLAYER_RPC.searchCacheSet, ({ query, result }, ctx) =>
			this.cacheResult(ctx.playerId, query, result),
		);
		bus.handle<void, void>("SearchController", PLAYER_RPC.searchCacheClear, (_req, ctx) => this.clear(ctx.playerId));
		bus.handle<void, void>("SearchController", PLAYER_RPC.searchCachePurge, (_req, ctx) => this.purgeStale(ctx.playerId));
		bus.handle<{ query: string }, SearchDebugResult>("SearchController", PLAYER_RPC.searchDebug, ({ query }, ctx) =>
			this.debug(ctx.playerId, query),
		);
	}

	attach(playerId: string, options: SearchControllerOptions): void {
		this.detach(playerId);
		const state: SearchState = {
			options,
			lifecycleAbort: new AbortController(),
			disposed: false,
			cache: new LRUCache<string, SearchResult>({
				max: 200,
				ttl: SearchController.CACHE_TTL,
				allowStale: false,
				updateAgeOnGet: true,
				dispose: (_value, key, reason) => options.debug(`[SearchCache] Disposed cache entry: ${key}, reason: ${reason}`),
			}),
		};
		this.states.set(playerId, state);
	}

	detach(playerId: string): void {
		const state = this.states.get(playerId);
		if (!state) return;
		this.states.delete(playerId);
		state.disposed = true;
		state.lifecycleAbort.abort();
		state.cache.clear();
	}

	public cache(playerId: string): LRUCache<string, SearchResult> | undefined {
		return this.states.get(playerId)?.cache;
	}

	private async search(
		playerId: string,
		query: string,
		requestedBy: TrackRequester,
		signal?: AbortSignal,
		plugin?: string | string[],
	): Promise<SearchResult> {
		const state = this.states.get(playerId);
		if (!state || state.disposed) throw new Error("SearchController is disposed");
		const { options } = state;
		const operationSignal = signal ? AbortSignal.any([signal, state.lifecycleAbort.signal]) : state.lifecycleAbort.signal;
		this.throwIfAborted(operationSignal);
		const requester = requestedBy ?? "Unknown";
		const requesterId = getRequesterId(requester) ?? "Unknown";
		options.debug(`[SearchController] Search called with query: ${query}, requestedBy: ${requesterId}, plugin: ${plugin}`);
		const cacheKey =
			plugin !== undefined ?
				`${this.key(query)}:${Array.isArray(plugin) ? plugin.slice().sort().join(",") : plugin}`
			:	this.key(query);
		const cached = options.cacheEnabled === false ? undefined : state.cache.get(cacheKey);
		if (cached) {
			options.debug(`[SearchCache] Using cached search result for: ${query}`);
			return withTrackRequester(cached, requester);
		}

		this.throwIfAborted(operationSignal);
		if (plugin === undefined) {
			const extensionResult = await options.extensionManager?.provideSearch(query, requesterId, operationSignal);
			this.throwIfAborted(operationSignal);
			if (extensionResult?.tracks?.length) {
				options.debug(`[SearchController] Extension handled search for query: ${query}`);
				this.storeResult(state, cacheKey, extensionResult);
				return withTrackRequester(extensionResult, requester);
			}
		}

		this.throwIfAborted(operationSignal);
		const pluginResult = await options.pluginManager.search(
			query,
			{
				requestedBy: requesterId,
				plugins: plugin,
				signal: operationSignal,
				playerId: options.pluginManager.hasPlayerRuntime(playerId) ? playerId : undefined,
			},
			operationSignal,
		);
		this.throwIfAborted(operationSignal);
		if (pluginResult?.tracks?.length) {
			options.debug(
				`[SearchController] Plugin search returned ${pluginResult.tracks.length} tracks (score: ${pluginResult.score?.score}%)`,
			);
			if (pluginResult.score) options.debug(`[SearchController] Search evaluation - ${pluginResult.score.reason}`);
			this.storeResult(state, cacheKey, pluginResult);
			return withTrackRequester(pluginResult, requester);
		}

		options.debug(`[SearchController] No search results for query: ${query}`);
		throw new Error(`No results found for: ${query}`);
	}

	private clear(playerId: string): void {
		const state = this.states.get(playerId);
		if (!state) return;
		const size = state.cache.size;
		state.cache.clear();
		state.options.debug(`[SearchCache] Cleared all ${size} search cache entries`);
	}

	private purgeStale(playerId: string): void {
		const state = this.states.get(playerId);
		if (!state) return;
		state.cache.purgeStale();
		state.options.debug(`[SearchCache] Purged stale search cache entries`);
	}

	private debug(playerId: string, query: string): SearchDebugResult {
		const state = this.states.get(playerId);
		if (!state || state.disposed) {
			return { isCached: false, cacheAge: undefined, pluginCount: 0, ttsFiltered: false };
		}
		const isCached = state.options.cacheEnabled !== false && state.cache.has(this.key(query));
		const allPlugins = state.options.pluginManager.getAll(playerId);
		const plugins = allPlugins.filter(
			(plugin) => !(plugin.name.toLowerCase() === "tts" && !query.toLowerCase().startsWith("tts:")),
		);
		return { isCached, cacheAge: undefined, pluginCount: plugins.length, ttsFiltered: allPlugins.length > plugins.length };
	}

	private getCached(playerId: string, query: string): SearchResult | null {
		const state = this.states.get(playerId);
		return !state || state.options.cacheEnabled === false ? null : (state.cache.get(this.key(query)) ?? null);
	}

	private cacheResult(playerId: string, query: string, result: SearchResult): void {
		const state = this.states.get(playerId);
		if (state) this.storeResult(state, query, result);
	}

	private storeResult(state: SearchState, query: string, result: SearchResult): void {
		if (state.disposed || state.options.cacheEnabled === false) return;
		state.cache.set(this.key(query), result);
		state.options.debug(`[SearchCache] Cached search result for: ${query} (${result.tracks.length} tracks)`);
	}

	private throwIfAborted(signal?: AbortSignal): void {
		if (signal?.aborted) throw new Error("Search request was aborted");
	}

	private key(query: string): string {
		return query.toLowerCase().trim();
	}
}
