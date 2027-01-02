import { BusExecError, type Bus, type ExecContext } from "../bus";
import { PlaybackMode, type Track } from "../types";
import type { AudioController } from "./AudioController";
import type { ForwardController } from "./ForwardController";
import type { QueueController } from "./QueueController";
import type { PlayFlowState } from "./types";

interface PlaySlot {
	mode: PlaybackMode;
	paused: boolean;
}

function isTrackObject(v: unknown): v is Track {
	return Boolean(v && typeof v === "object" && typeof (v as Track).url === "string" && typeof (v as Track).title === "string");
}

/**
 * Handles `input.normalize`, `play.stop`, `play.pause`, `play.resume`, `remote.exit`, and `playbackMode`.
 */
export class PlayController {
	private readonly slots = new Map<string, PlaySlot>();

	public constructor(
		private readonly bus: Bus,
		private readonly queue: QueueController,
		private readonly audio: AudioController,
		private readonly forward: ForwardController,
	) {
		this.register();
	}

	private readonly stopEpochs = new Map<string, number>();

	/** Bumped by every `play.stop`; a playback request started under an older value must not start audio. */
	public stopEpoch(playerId: string): number {
		return this.stopEpochs.get(playerId) ?? 0;
	}

	public ensure(playerId: string): PlaySlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = { mode: PlaybackMode.NATIVE, paused: false };
			this.slots.set(playerId, slot);
		}
		return slot;
	}

	public getMode(playerId: string): PlaybackMode {
		if (this.forward.isForwarding(playerId)) return PlaybackMode.FORWARD;
		return this.slots.get(playerId)?.mode ?? PlaybackMode.NATIVE;
	}

	public setMode(playerId: string, mode: PlaybackMode): void {
		this.ensure(playerId).mode = mode;
	}

	public isPaused(playerId: string): boolean {
		return this.slots.get(playerId)?.paused ?? false;
	}

	public detach(playerId: string): void {
		this.slots.delete(playerId);
		this.stopEpochs.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const epoch = this.stopEpochs.get(oldId);
		if (epoch !== undefined) {
			this.stopEpochs.delete(oldId);
			this.stopEpochs.set(newId, epoch);
		}
		const slot = this.slots.get(oldId);
		if (!slot) return;
		this.slots.delete(oldId);
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.bus.unregOwner("PlayController");
		this.slots.clear();
		this.stopEpochs.clear();
	}

	private register(): void {
		this.bus.on("player.created", (_payload, meta) => {
			if (meta.playerId) this.ensure(meta.playerId);
		});

		const pauseIfFlagged = (_payload: unknown, meta: { playerId?: string }) => {
			const playerId = meta.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (slot?.paused) {
				this.audio.getAudioPlayer(playerId)?.pause();
			}
		};
		this.bus.on("remote.enter", (_payload, meta) => {
			if (!meta.playerId) return;
			const slot = this.ensure(meta.playerId);
			if (!this.forward.isForwarding(meta.playerId)) {
				slot.mode = PlaybackMode.REMOTE;
			}
		});
		this.bus.on("remote.exit", (_payload, meta) => {
			if (!meta.playerId) return;
			const slot = this.ensure(meta.playerId);
			if (slot.mode === PlaybackMode.REMOTE) {
				slot.mode = PlaybackMode.NATIVE;
			}
		});
		this.bus.on("track.started", pauseIfFlagged);
		this.bus.on("audio.playing", pauseIfFlagged);

		this.bus.register("PlayController", "play.clearPause", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (slot) slot.paused = false;
		});

		this.bus.register("PlayController", "input.normalize", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) throw new Error("playerId is required");
			if (this.getMode(playerId) === PlaybackMode.FORWARD) {
				throw new Error("Cannot control playback while in forward mode (subscribed to a leader)");
			}

			const state = ctx.input;
			const qEntry = this.queue.ensure(playerId);
			state.alreadyPlaying = Boolean(qEntry.currentTrack);
			state.queueVersion = qEntry.version;
			if (!state.alreadyPlaying) {
				this.ensure(playerId).paused = false;
			}

			const raw = state.query;
			if (Array.isArray(raw)) {
				const valid = raw.filter(isTrackObject);
				if (valid.length === 0) throw new Error("No valid tracks provided");
				state.tracks = valid;
				state.track = valid[0];
			} else if (isTrackObject(raw)) {
				state.tracks = [raw];
				state.track = raw;
			} else if (typeof raw === "string") {
				const trimmed = raw.trim();
				if (!trimmed) throw new Error("Search query cannot be empty");
				state.query = trimmed;
			} else {
				throw new Error("Invalid play input: expected query string, Track, or Track[]");
			}
			return state;
		});

		this.bus.register("PlayController", "play.pause", async (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const audioSlot = this.audio.get(playerId);
			const qEntry = this.queue.get(playerId);
			const track = audioSlot?.activeTrack ?? audioSlot?.loadingTrack ?? qEntry?.currentTrack ?? null;
			if (!audioSlot?.activeResource && !audioSlot?.activeStream?.handle && !track) return false;
			const slot = this.ensure(playerId);
			const wasPaused = slot.paused;
			slot.paused = true;
			const vals = await ctx.exec("audio.pause", { playerId });
			const ok = Boolean(vals.at(-1));
			if (!ok && !wasPaused && (audioSlot?.activeResource || audioSlot?.activeStream?.handle || track)) {
				this.bus.emit(playerId, "player.paused", { track }, "PlayController");
				return true;
			}
			return ok;
		});

		this.bus.register("PlayController", "play.resume", async (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.ensure(playerId);
			const wasPaused = slot.paused;
			slot.paused = false;
			const vals = await ctx.exec("audio.resume", { playerId });
			const ok = Boolean(vals.at(-1));
			const audioSlot = this.audio.get(playerId);
			if (!ok && wasPaused && (audioSlot?.activeResource || audioSlot?.activeStream?.handle)) {
				this.bus.emit(playerId, "player.resumed", { track: audioSlot.activeTrack }, "PlayController");
				return true;
			}
			return ok;
		});

		this.bus.register(
			"PlayController",
			"play.stop",
			async (ctx: ExecContext<{ playerId?: string; clearQueue?: boolean; excludeLanes?: readonly string[] }>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return;
				const slot = this.ensure(playerId);
				slot.paused = false;
				this.stopEpochs.set(playerId, this.stopEpoch(playerId) + 1);
				const exclude = new Set(ctx.input?.excludeLanes ?? []);
				const stopReason = new BusExecError("ABORTED", "Playback stopped", { execName: "*", playerId });
				for (const lane of ["play", "stream", "seek", "related", "recovery", ...(ctx.input?.clearQueue ? ["tts"] : [])]) {
					if (!exclude.has(lane)) this.bus.abortLane(playerId, lane, stopReason);
				}
				this.bus.abortExec(playerId, "play.request", stopReason);
				this.bus.abortExec(playerId, "play.next", stopReason);
				await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true });
				await ctx.exec("stream.destroy", { playerId });
				await ctx.try("preload.cancel", { playerId }, { playerId });
				const qEntry = this.queue.get(playerId);
				if (qEntry) {
					qEntry.currentTrack = null;
					if (ctx.input?.clearQueue) {
						qEntry.tracks = [];
						qEntry.willNext = null;
					}
				}
				this.bus.emit(playerId, "player.stopped", {}, "PlayController");
			},
		);

		this.bus.register("PlayController", "remote.exit", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.ensure(playerId);
			if (slot.mode === PlaybackMode.REMOTE) {
				slot.mode = PlaybackMode.NATIVE;
				this.bus.emit(playerId, "remote.exited", {}, "PlayController");
			}
		});
	}
}
