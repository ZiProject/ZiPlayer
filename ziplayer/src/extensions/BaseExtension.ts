import type {
	SourceExtension,
	ExtensionContext,
	SearchResult,
	ExtensionPlayRequest,
	ExtensionPlayResponse,
	ExtensionAfterPlayPayload,
	ExtensionStreamRequest,
	StreamInfo,
	ExtensionSearchRequest,
	PlayerDebugLevel,
} from "../types";
import type { Bus } from "../bus";
import type { Player } from "../player/Player";
type PlayerEvent = any;
type PlayerEventType = string;
import { EventEmitter } from "events";

export abstract class BaseExtension extends EventEmitter implements SourceExtension {
	abstract name: string;
	abstract version: string;
	priority?: number; // Higher = run first
	abstract active(busOrContext: any, manager?: any): boolean | Promise<boolean>;
	attach?(playerId: string, player: Player): void | Promise<void>;
	detach?(playerId: string): void | Promise<void>;
	dispose?(): void | Promise<void>;
	private readonly busUnsubscribers = new Map<Player, Set<() => void>>();

	/**
	 * Subscribe to this extension's player's scoped Bus events. Subscriptions are
	 * automatically released when the extension is detached from the player.
	 */
	protected subscribeBus<K extends PlayerEventType>(
		type: K,
		listener: (event: Extract<PlayerEvent, { type: K }>) => void,
		player: Player,
	): () => void {
		if (!player || player.isDestroyed) {
			throw new Error(`Cannot subscribe ${this.name} to Bus events without an attached player`);
		}

		const unsubscribe = player.bus.on(type, listener as any, { playerId: player.playerId });
		let playerUnsubscribers = this.busUnsubscribers.get(player);
		if (!playerUnsubscribers) {
			playerUnsubscribers = new Set();
			this.busUnsubscribers.set(player, playerUnsubscribers);
		}
		playerUnsubscribers.add(unsubscribe);
		return () => {
			unsubscribe();
			playerUnsubscribers?.delete(unsubscribe);
			if (playerUnsubscribers?.size === 0) this.busUnsubscribers.delete(player);
		};
	}

	/** @internal Called by ExtensionManager when the extension is detached. */
	releaseBusSubscriptions(player?: Player): void {
		const players = player ? [player] : [...this.busUnsubscribers.keys()];
		for (const attachedPlayer of players) {
			const unsubscribers = this.busUnsubscribers.get(attachedPlayer);
			if (!unsubscribers) continue;
			for (const unsubscribe of [...unsubscribers]) unsubscribe();
			this.busUnsubscribers.delete(attachedPlayer);
		}
	}

	private hostBus?: Bus;

	/** @internal Called by the manager before `active()` so `debug()` can log without any player. */
	bindBus(bus: Bus): void {
		this.hostBus = bus;
	}

	// Player event forwarders
	protected forwardToPlayer(player: Player | null | undefined, event: string, ...args: any[]): void {
		if (player && !player.isDestroyed) {
			player.emit(event as any, ...args);
		}
	}

	/**
	 * Priority-aware debug logger for extensions. Tagged with the extension's name and written to the manager's
	 * `debug` channel (the extension keeps no player of its own, so there is no player to forward to).
	 */
	protected debugLog(level: PlayerDebugLevel, message?: any, ...args: any[]): void {
		const text = `[${this.name}] ${message ?? ""}`.trimEnd();
		const mapped =
			level === "error" ? "error"
			: level === "warn" ? "warn"
			: "debug";
		this.hostBus?.logLine(mapped, text, args.length ? { args } : undefined);
	}

	/** Convenience default-level (`debug`) shorthand for {@link debugLog}. */
	protected debug(message?: any, ...args: any[]): void {
		this.debugLog("debug", message, ...args);
	}

	// Direct player control methods (the player is always passed in: one extension serves many players)
	protected async playerPlayNext(player: Player): Promise<void> {
		if (player && !player.isDestroyed) {
			await (player as any).playNext();
		}
	}

	protected async playerSkip(player: Player): Promise<void> {
		if (player && !player.isDestroyed) {
			(player as any).skip();
		}
	}

	protected updatePlayerState(player: Player, state: Partial<{ playing: boolean; paused: boolean; track: any }>): void {
		if (player && !player.isDestroyed && state.track !== undefined) {
			(player.queue as any).currentTrack = state.track;
		}
	}

	onRegister?(context: ExtensionContext): void | Promise<void>;
	onDestroy?(context: ExtensionContext): void | Promise<void>;
	beforePlay?(
		context: ExtensionContext,
		payload: ExtensionPlayRequest,
	): Promise<ExtensionPlayResponse | void> | ExtensionPlayResponse | void;
	afterPlay?(context: ExtensionContext, payload: ExtensionAfterPlayPayload): Promise<void> | void;
	provideSearch?(
		context: ExtensionContext,
		payload: ExtensionSearchRequest,
	): Promise<SearchResult | null | undefined> | SearchResult | null | undefined;
	provideStream?(
		context: ExtensionContext,
		payload: ExtensionStreamRequest,
	): Promise<StreamInfo | null | undefined> | StreamInfo | null | undefined;
}
