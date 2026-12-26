import type { EventEmitter } from "node:events";
import type { Bus, EventMeta } from "../bus";

export interface EventBridgeHost {
	getPlayer(playerId: string): EventEmitter | undefined;
	emitManager(event: string, ...args: any[]): void;
	touchActivity?(playerId: string): void;
}

/**
 * Single bridge translating internal `Bus` events into public `Player` and `PlayerManager` events.
 */
export function attachEventBridge(bus: Bus, host: EventBridgeHost): () => void {
	return bus.on("*", (payload: any, meta: EventMeta) => {
		const playerId = meta.playerId;
		if (playerId) host.touchActivity?.(playerId);
		const player = playerId ? host.getPlayer(playerId) : undefined;
		if (!player) return;

		const emit = (event: string, ...args: any[]) => {
			player.emit(event, ...args);
			host.emitManager(event, player, ...args);
		};

		switch (meta.type) {
			case "track.started":
				if (payload?.track) emit("trackStart", payload.track);
				break;
			case "audio.idle":
				if (payload?.track) emit("trackEnd", payload.track);
				break;
			case "queue.ended":
				emit("queueEnd");
				break;
			case "track.error":
				emit("playerError", payload?.error ?? new Error("Playback error"), payload?.track);
				break;
			case "conn.error":
				emit("connectionError", payload?.error ?? new Error("Connection error"));
				break;
			case "volume.changed":
				emit("volumeChange", payload?.oldVolume, payload?.newVolume);
				break;
			case "queue.add":
				if (payload?.track) emit("queueAdd", payload.track);
				break;
			case "queue.addList":
				if (payload?.tracks) emit("queueAddList", payload.tracks);
				break;
			case "queue.remove":
				if (payload?.track) emit("queueRemove", payload.track, payload.index ?? 0);
				break;
			case "player.paused":
				emit("playerPause", payload?.track);
				break;
			case "player.resumed":
				emit("playerResume", payload?.track);
				break;
			case "player.stopped":
				emit("playerStop");
				break;
			case "destroyed":
				emit("playerDestroy");
				break;
			case "tts.started":
				emit("ttsStart", payload ?? {});
				break;
			case "tts.ended":
				emit("ttsEnd");
				break;
			case "filter.changed":
				if (payload?.action === "add" && payload.filter) emit("filterApplied", payload.filter);
				else if (payload?.action === "remove" && payload.filter) emit("filterRemoved", payload.filter);
				else if (payload?.action === "clear") emit("filtersCleared");
				break;
			case "filter.applied":
				emit("filtersApplied", { filters: payload?.filters ?? [], position: payload?.position ?? 0 });
				break;
			case "track.seeked":
				if (payload?.track) emit("seek", { track: payload.track, position: payload.position ?? 0 });
				break;
			case "willPlay":
				if (payload?.track) emit("willPlay", payload.track, payload.relatedTracks ?? []);
				break;
			case "track.stuck":
				emit("trackStuck", payload?.track ?? null);
				break;
			case "track.endedEarly":
				if (payload?.track) {
					emit(
						"debug",
						`[audio] track ended early: "${payload.track.title}" (${Math.round(payload.playedMs ?? 0)}ms / ${Math.round(payload.durationMs ?? 0)}ms)`,
					);
				}
				break;
			case "forward.started": {
				const leader = payload?.leaderId ? host.getPlayer(payload.leaderId) : undefined;
				emit("forwardModeStart", leader);
				break;
			}
			case "forward.ended": {
				const leader = payload?.leaderId ? host.getPlayer(payload.leaderId) : undefined;
				emit("forwardModeEnd", leader, payload?.reason);
				break;
			}
		}
	});
}
