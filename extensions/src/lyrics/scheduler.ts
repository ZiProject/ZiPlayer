import type { Player, Track } from "ziplayer";
import { getPlaybackSpeed, getTrackKey, trunc } from "./metadata";
import { parseLRC } from "./parser";
import type { LyricsLine, LyricsPlayerBinding, LyricsResult, LyricsSchedule } from "./types";

export class LyricsScheduler {
	private readonly schedules = new Map<Player, LyricsSchedule>();

	constructor(
		private readonly getBinding: (player: Player) => LyricsPlayerBinding | undefined,
		private readonly debug: (msg: string) => void,
	) {}

	get(player: Player): LyricsSchedule | undefined {
		return this.schedules.get(player);
	}

	start(player: Player, track: Track, result: LyricsResult, lrc: string, initialPosMs: number, speed = 1): void {
		if (!lrc) return;
		this.clear(player);
		const lines = parseLRC(lrc);
		if (!lines.length) {
			this.debug("parseLRC: no timed lines");
			return;
		}
		const schedule: LyricsSchedule = {
			trackKey: getTrackKey(track),
			timer: null,
			basePositionMs: Math.max(0, initialPosMs),
			basePlayerMs: Math.max(0, player.getTime?.().current ?? initialPosMs),
			anchoredAt: Date.now(),
			speed,
			lines,
			nextIndex: 0,
			lastEmittedIndex: -1,
			result,
		};
		this.schedules.set(player, schedule);
		this.debug(`schedule: ${lines.length} lines; pos=${schedule.basePositionMs}ms speed=${speed}`);
		this.sync(player, schedule.basePositionMs, speed);
	}

	sync(player: Player, positionMs: number, speed = 1): void {
		const sched = this.schedules.get(player);
		if (!sched) return;
		if (sched.timer) {
			clearTimeout(sched.timer);
			sched.timer = null;
		}
		const clampedPos = Math.max(0, Number.isFinite(positionMs) ? positionMs : 0);
		sched.basePositionMs = clampedPos;
		sched.basePlayerMs = Math.max(0, player.getTime?.().current ?? clampedPos);
		sched.anchoredAt = Date.now();
		sched.speed = Number.isFinite(speed) && speed > 0 ? speed : 1;

		let currentIdx = -1;
		for (let i = 0; i < sched.lines.length; i++) {
			if (sched.lines[i].timeMs <= sched.basePositionMs) currentIdx = i;
			else break;
		}
		sched.nextIndex = currentIdx + 1;
		if (currentIdx >= 0 && currentIdx !== sched.lastEmittedIndex) {
			sched.lastEmittedIndex = currentIdx;
			this.debug(`sync emit at idx=${currentIdx} (pos=${sched.basePositionMs}ms, speed=${sched.speed})`);
			this.emitLineAtIndex(player, sched.lines, currentIdx, sched.result);
		} else if (currentIdx < 0) {
			sched.lastEmittedIndex = -1;
		}
		this.scheduleNextLine(player, sched);
	}

	pause(player: Player): void {
		const sched = this.schedules.get(player);
		if (!sched || sched.pausedAt !== undefined) return;

		if (sched.timer) clearTimeout(sched.timer);
		sched.timer = null;
		sched.basePositionMs = this.getElapsedMs(player, sched);
		sched.pausedAt = Date.now();
		this.debug(`paused lyrics sync at=${sched.pausedAt} pos=${sched.basePositionMs}ms`);
	}

	resume(player: Player): void {
		const sched = this.schedules.get(player);
		if (!sched || sched.pausedAt === undefined) return;

		sched.pausedAt = undefined;
		const speed = getPlaybackSpeed(player.filter?.active);
		this.sync(player, sched.basePositionMs, speed);
	}

	clear(player: Player): void {
		const sched = this.schedules.get(player);
		if (!sched) return;
		if (sched.timer) clearTimeout(sched.timer);
		this.debug(`cleared timer=${sched.timer ? 1 : 0}`);
		this.schedules.delete(player);
	}

	private getElapsedMs(player: Player, sched: LyricsSchedule): number {
		if (sched.pausedAt !== undefined) return sched.basePositionMs;
		const playerTime = player.getTime?.().current;
		if (typeof playerTime === "number" && Number.isFinite(playerTime)) {
			if (playerTime > sched.basePlayerMs || player.audioPlayer?.state?.status === "playing") {
				return sched.basePositionMs + Math.max(0, playerTime - sched.basePlayerMs) * sched.speed;
			}
		}
		return sched.basePositionMs + (Date.now() - sched.anchoredAt) * sched.speed;
	}

	private scheduleNextLine(player: Player, sched: LyricsSchedule): void {
		if (this.schedules.get(player) !== sched || player.isDestroyed || sched.pausedAt !== undefined) return;
		const line = sched.lines[sched.nextIndex];
		if (!line) {
			return;
		}

		const elapsed = this.getElapsedMs(player, sched);
		const delayMs = Math.max(0, Math.round((line.timeMs - elapsed) / sched.speed));
		sched.timer = setTimeout(() => {
			sched.timer = null;
			if (this.schedules.get(player) !== sched) return;
			const index = sched.nextIndex++;
			sched.lastEmittedIndex = index;
			this.emitLineAtIndex(player, sched.lines, index, sched.result);
			this.scheduleNextLine(player, sched);
		}, delayMs);
	}

	private emitLineAtIndex(player: Player, lines: LyricsLine[], idx: number, result?: LyricsResult): void {
		const prev = idx > 0 ? lines[idx - 1] : undefined;
		const curr = lines[idx];
		const next = idx + 1 < lines.length ? lines[idx + 1] : undefined;

		const track = player.queue.currentTrack;
		if (!track) return;

		const payload: LyricsResult = {
			...(result || {
				provider: "lrclib",
				source: "LRCLIB",
				url: "https://lrclib.net/",
			}),
			current: curr?.text ?? null,
			previous: prev?.text ?? null,
			next: next?.text ?? null,
			text: curr?.text ?? null,
			lineIndex: idx,
			timeMs: curr?.timeMs ?? 0,
		};

		this.debug(`emit line idx=${idx} t=${curr?.timeMs} "${trunc(curr?.text || "", 80)}"`);
		const manager = this.getBinding(player)?.manager;
		if (manager && typeof (manager as any).emit === "function") {
			manager.emit("lyricsChange", player, track, payload);
		} else {
			(player as any)?.emit?.("lyricsChange", track, payload);
		}
	}
}
