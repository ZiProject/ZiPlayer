import type { Player } from "../structures/Player";
import type { PlayerEventType, Bus, PlayerEvent } from "../structures/Bus";
import { playerDataMap } from "../structures/PlayerDataRegistry";
import { BUS_CHANNEL, BUS_OUTPUT, CONTROLLER_RPC, PLAYER_EVENT_TYPES } from "../structures/BusContract";
import { PlayerEventDebug } from "./PlayerEventDebug";
import { describeEvent, traceEvent } from "./PlayerEventTrace";

interface PlayerEventBridgeSlot {
	playerAttached: boolean;
	playerId: string;
	eventDebug: PlayerEventDebug;
	recent: Map<string, number>;
	disposed: boolean;
	unsubscribers: Array<() => void>;
}

/**
 * Bridges canonical Bus events (and the `player.emitTtsStart`/`emitTtsEnd` RPCs) to
 * `BUS_CHANNEL.playerEvent` so `Player` emits its public events via the Bus without
 * any controller holding a direct `Player` reference or calling `player.emit(...)`.
 */
export class PlayerEventBridge {
	private get slots(): Map<string, PlayerEventBridgeSlot> {
		return playerDataMap(this.bus, "controller.playerEventBridge.slots");
	}

	public constructor(private readonly bus: Bus) {
		bus.handle<{ track: any }, void>("PlayerEventBridge", CONTROLLER_RPC.playerEmitTtsStart, ({ track }, ctx) => {
			const slot = this.slots.get(ctx.playerId);
			if (slot && !slot.disposed && slot.playerAttached) {
				this.bus.emit(BUS_CHANNEL.playerEvent, { playerId: ctx.playerId, event: "ttsStart", args: [{ track }] });
			}
		});
		bus.handle<void, void>("PlayerEventBridge", CONTROLLER_RPC.playerEmitTtsEnd, (_req, ctx) => {
			const slot = this.slots.get(ctx.playerId);
			if (slot && !slot.disposed && slot.playerAttached) {
				this.bus.emit(BUS_CHANNEL.playerEvent, { playerId: ctx.playerId, event: "ttsEnd", args: [] });
			}
		});
		bus.onOutput(BUS_OUTPUT.connectionError, (event) => {
			const slot = this.slots.get(event.playerId);
			if (!slot || slot.disposed || !slot.playerAttached) return;
			this.bus.emit(BUS_CHANNEL.playerEvent, {
				playerId: event.playerId,
				event: "connectionError",
				args: [event.error],
			});
		});
	}

	/** Opens a slot for `playerId` and subscribes to every canonical event type for it. */
	public attach(playerId: string, eventDebug: PlayerEventDebug): void {
		if (this.slots.has(playerId)) this.detach(playerId);
		const slot: PlayerEventBridgeSlot = {
			playerAttached: false,
			playerId,
			eventDebug,
			recent: new Map(),
			disposed: false,
			unsubscribers: [],
		};
		this.slots.set(playerId, slot);
		this.debug(slot, "attached");
		for (const type of PLAYER_EVENT_TYPES)
			slot.unsubscribers.push(this.bus.subscribe(playerId, type, (event) => this.forward(playerId, event)));
	}

	/** Marks `playerId`'s Player facade as ready to receive `BUS_CHANNEL.playerEvent`. */
	public attachPlayer(playerId: string, _player?: Player): void {
		const slot = this.slots.get(playerId);
		if (slot) slot.playerAttached = true;
	}

	/** Closes `playerId`'s slot. Bus event subscriptions are torn down separately by
	 *  `Bus.disposePlayer(playerId)`. */
	public detach(playerId: string): void {
		const slot = this.slots.get(playerId);
		if (slot) {
			slot.disposed = true;
			slot.recent.clear();
			for (const unsubscribe of slot.unsubscribers.splice(0)) unsubscribe();
		}
		this.slots.delete(playerId);
	}

	private forward(playerId: string, event: PlayerEvent): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		if (slot.disposed) {
			this.debug(slot, "DROP EVENT", { ...describeEvent(event), reason: "disposed" });
			return;
		}
		const trace = traceEvent(event);
		const publicType = this.toPublicEventName(event.type);
		if (!publicType) {
			this.debug(slot, "UNMAPPED BUS EVENT", { ...describeEvent(event), sequence: trace.sequence });
			return;
		}
		const args = this.toArgs(event);
		const previous = slot.recent.get(trace.fingerprint);
		if (previous !== undefined) {
			this.debug(slot, "DUPLICATE PROPAGATION", {
				sequence: trace.sequence,
				previousSequence: previous,
				fingerprint: trace.fingerprint,
				...describeEvent(event),
			});
		}
		slot.recent.set(trace.fingerprint, trace.sequence);
		this.debug(slot, "BUS -> PLAYER", {
			sequence: trace.sequence,
			busEvent: event.type,
			playerEvent: publicType,
			args: this.describeArgs(slot, event, args),
		});
		if (!slot.playerAttached) return;
		try {
			this.bus.emit(BUS_CHANNEL.playerEvent, { playerId, event: publicType, args });
			this.debug(slot, "PLAYER EMIT OK", { sequence: trace.sequence, event: publicType });
		} catch (error) {
			this.debug(slot, "PLAYER EMIT ERROR", { sequence: trace.sequence, event: publicType, error });
		}
	}

	private toPublicEventName(type: PlayerEventType): string | null {
		switch (type) {
			case "initialized":
				return "initialized";
			case "ready":
				return "ready";
			case "destroyed":
				return "destroyed";
			case "TRACK_LOADING":
				return "trackLoading";
			case "TRACK_LOADED":
				return "trackLoaded";
			case "TRACK_STARTED":
				return "trackStart";
			case "TRACK_ERROR":
				return "playerError";
			case "TRACK_END":
				return "trackEnd";
			case "STREAM_ABORTED":
				return "streamAborted";
			case "STUCK_DETECTED":
				return "trackStuck";
			case "RECOVERY_STARTED":
				return "recoveryStart";
			case "RECOVERY_FAILED":
				return "recoveryFailed";
			case "preloadStateChanged":
				return "preloadStateChanged";
			case "preloadPromoted":
				return "preloadPromoted";
			case "preloadCancelled":
				return "preloadCancelled";
			case "queueChanged":
				return "queueChange";
			case "volumeRequested":
				return "volumeChange";
			case "playbackStateChanged":
				return "playbackStateChanged";
			case "playbackSessionCreated":
				return "playbackSessionCreated";
			case "trackRequested":
				return "trackRequested";
			case "stateChanged":
				return "stateChanged";
			case "willPlay":
				return "willPlay";
			case "queueEnd":
				return "queueEnd";
			case "playerPause":
				return "playerPause";
			case "playerResume":
				return "playerResume";
			case "playerStop":
				return "playerStop";
			case "seek":
				return "seek";
			case "filterApplied":
				return "filterApplied";
			case "filterRemoved":
				return "filterRemoved";
			case "filtersCleared":
				return "filtersCleared";
			case "queueAdd":
				return "queueAdd";
			case "queueAddList":
				return "queueAddList";
			case "queueRemove":
				return "queueRemove";
			case "streamError":
				return "streamError";
			case "forwardModeStart":
				return "forwardModeStart";
			case "forwardModeEnd":
				return "forwardModeEnd";
			default:
				return null;
		}
	}

	private toArgs(event: PlayerEvent): any[] {
		switch (event.type) {
			case "TRACK_STARTED":
				return [event.track];
			case "TRACK_ERROR":
				return [event.error, event.session.track ?? undefined];
			case "TRACK_END":
				return event.session.track ? [event.session.track] : [];
			case "STUCK_DETECTED":
				return [event.session.track ?? null];
			case "RECOVERY_FAILED":
				return [];
			case "trackRequested":
				return [event.track, event.session];
			case "stateChanged":
				return [event.oldState, event.newState];
			case "queueAdd":
				return [event.track];
			case "queueAddList":
				return [event.tracks];
			case "queueRemove":
				return [event.track, event.index];
			case "queueChanged":
				return [event.queue];
			case "volumeRequested":
				return [event.oldVolume, event.newVolume];
			case "willPlay":
				return [event.track, event.relatedTracks ?? event.upcomingTracks];
			case "playerPause":
			case "playerResume":
				return [event.track];
			case "seek":
				return [{ track: event.track, position: event.position }];
			case "filterApplied":
			case "filterRemoved":
				return [event.filter];
			case "streamError":
				return [event.error, event.track];
			case "forwardModeStart":
				return [event.leader];
			case "forwardModeEnd":
				return [event.leader, event.reason];
			case "preloadStateChanged":
				return [event.state];
			case "preloadPromoted":
				return [event.track];
			case "preloadCancelled":
				return [];
			case "initialized":
			case "ready":
			case "destroyed":
				return [];
			default:
				return "session" in event && event.session ? [event.session] : [];
		}
	}
	private describeArgs(slot: PlayerEventBridgeSlot, event: PlayerEvent, args: any[]): any {
		if (event.type === "TRACK_ERROR") return { error: event.error?.message, track: event.session.track?.id };
		return args.map((arg) => this.describeDebugArg(slot, arg));
	}
	private describeDebugArg(_slot: PlayerEventBridgeSlot, arg: any): any {
		return arg;
	}
	private debug(slot: PlayerEventBridgeSlot, message: string, ...args: any[]): void {
		try {
			slot.eventDebug.bridge(`[PlayerEventBridge:${slot.playerAttached ? slot.playerId : "unattached"}] ${message}`, ...args);
		} catch {
			/* Debugging must never affect playback/event propagation. */
		}
	}
}
