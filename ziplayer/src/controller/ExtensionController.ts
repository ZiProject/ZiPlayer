import type { Bus } from "../structures/Bus";
import { playerDataMap } from "../structures/PlayerDataRegistry";
import { CONTROLLER_RPC, PLAYER_QUERY, PLAYER_RPC } from "../structures/BusContract";
import type { ExtensionManager } from "../extensions";
import type { BaseExtension } from "../extensions/BaseExtension";
import type {
	ExtensionPlayRequest,
	ExtensionPlayResponse,
	ExtensionAfterPlayPayload,
	ExtensionMethod,
	ExtensionContext,
} from "../types";

/**
 * Shared, singleton controller: owns extension-related Bus RPC/query
 * registration for every player. Registered once; routed per player via
 * `attach`/`detach`.
 */
export class ExtensionController {
	private get managers(): Map<string, ExtensionManager> {
		return playerDataMap(this.bus, "controller.extension.managers");
	}

	constructor(private readonly bus: Bus) {
		bus.handle<Record<string, never> | undefined, BaseExtension[]>(
			"ExtensionController",
			PLAYER_RPC.extensionList,
			(_req, ctx) => this.manager(ctx.playerId)?.getAll() ?? [],
		);
		bus.handle<{ name: string }, BaseExtension | undefined>("ExtensionController", PLAYER_RPC.extensionGet, ({ name }, ctx) =>
			this.manager(ctx.playerId)?.get(name),
		);
		bus.handle<{ name: string }, boolean>("ExtensionController",
			PLAYER_RPC.extensionEnable,
			({ name }, ctx) => this.manager(ctx.playerId)?.enable(name) ?? false,
		);
		bus.handle<{ name: string }, boolean>("ExtensionController",
			PLAYER_RPC.extensionDisable,
			({ name }, ctx) => this.manager(ctx.playerId)?.disable(name) ?? false,
		);
		bus.handle<{ extension: BaseExtension }, void>("ExtensionController", PLAYER_RPC.extensionAdd, async ({ extension }, ctx) => {
			await this.manager(ctx.playerId)?.attach(extension);
		});
		bus.handle<{ extension: BaseExtension }, boolean>("ExtensionController",
			PLAYER_RPC.extensionRemove,
			({ extension }, ctx) => this.manager(ctx.playerId)?.unregister(extension) ?? false,
		);
		bus.handle<ExtensionPlayRequest, { request: ExtensionPlayRequest; response: ExtensionPlayResponse }>("ExtensionController",
			CONTROLLER_RPC.extensionBeforePlay,
			async (request, ctx) => {
				const mgr = this.manager(ctx.playerId);
				if (!mgr) return { request, response: {} };
				return mgr.beforePlayHooks(request);
			},
		);
		bus.handle<ExtensionAfterPlayPayload, void>("ExtensionController", CONTROLLER_RPC.extensionAfterPlay, async (payload, ctx) => {
			const mgr = this.manager(ctx.playerId);
			if (mgr) await mgr.afterPlayHooks(payload);
		});
		bus.handle<{ extension: string; method: ExtensionMethod; context: ExtensionContext; payload?: unknown }, unknown>("ExtensionController",
			PLAYER_RPC.extensionInvoke,
			async ({ extension, method, context, payload }, ctx) => {
				const mgr = this.manager(ctx.playerId);
				if (!mgr) return undefined;
				return mgr.invoke(extension, method, context, payload);
			},
		);
	}

	attach(playerId: string, extensionManager: ExtensionManager): void {
		if (this.managers.has(playerId)) this.detach(playerId);
		this.managers.set(playerId, extensionManager);
	}
	detach(playerId: string): void {
		const manager = this.managers.get(playerId);
		this.managers.delete(playerId);
		manager?.destroy();
	}
	public getManager(playerId: string): ExtensionManager | undefined {
		return this.managers.get(playerId);
	}
	public has(playerId: string): boolean {
		return this.managers.has(playerId);
	}
	private manager(playerId: string): ExtensionManager | undefined {
		return this.managers.get(playerId);
	}
}
