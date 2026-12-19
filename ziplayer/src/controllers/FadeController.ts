import type { AudioResource } from "@discordjs/voice";
import type { Bus, BusOwner, ExecContext } from "../bus";
import type { AudioController } from "./AudioController";
import type { PlayFlowState } from "./types";

const PCM_BYTES_PER_SECOND = 192_000; // 48 kHz * 2 channels * 2 bytes (16-bit LE)
const DEFAULT_FADE_MS = 1000;
const STEP_MS = 40;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const t = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(t);
			reject(signal?.reason);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function getBufferedMs(resource: AudioResource): number {
	const volBytes = (resource.volume as any)?.readableLength ?? 0;
	const playBytes = (resource.playStream as any)?.readableLength ?? 0;
	return ((volBytes + playBytes) / PCM_BYTES_PER_SECOND) * 1000;
}

/**
 * Handles `fade.in`, `fade.out`, and `fade.watch` (including crossfade & smartTransition duration).
 */
export class FadeController {
	private readonly b: BusOwner;
	private readonly watchers = new Map<string, AbortController>();

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		this.b = bus.owner("FadeController");
		this.register();
	}

	public detach(playerId: string): void {
		const ac = this.watchers.get(playerId);
		if (ac) {
			ac.abort();
			this.watchers.delete(playerId);
		}
	}

	public dispose(): void {
		this.b.dispose();
		for (const ac of this.watchers.values()) ac.abort();
		this.watchers.clear();
	}

	private resolveFadeMs(state: PlayFlowState): number {
		if (typeof state.fadeMs === "number") return Math.max(0, state.fadeMs);
		const opts = state.player?.options;
		if (!opts?.crossfade?.enabled) return 0;
		const smart = opts.smartTransition;
		let duration = smart?.enabled ? (smart.baseDurationMs ?? opts.crossfade.durationMs ?? DEFAULT_FADE_MS) : (opts.crossfade.durationMs ?? DEFAULT_FADE_MS);
		if (smart?.enabled && smart.genreAware && state.track?.metadata?.genre) {
			const g = String(state.track.metadata.genre).toLowerCase().trim();
			const map = smart.genreDurations;
			if (map && typeof map[g] === "number") duration = map[g];
		}
		const minMs = smart?.minDurationMs ?? 0;
		const maxMs = smart?.maxDurationMs ?? 8000;
		return Math.max(minMs, Math.min(maxMs, duration));
	}

	private async rampVolume(
		resource: AudioResource,
		fromGain: number,
		toGain: number,
		durationMs: number,
		playerId: string,
		track: any,
		signal?: AbortSignal,
	): Promise<void> {
		if (!resource.volume) return;
		if (durationMs <= 0) {
			resource.volume.setVolume(this.audio.computeTargetVolume(playerId, track, toGain));
			return;
		}
		const steps = Math.max(1, Math.round(durationMs / STEP_MS));
		const stepMs = durationMs / steps;
		for (let i = 1; i <= steps; i++) {
			if (signal?.aborted || resource.ended) return;
			const t = i / steps;
			const gain = fromGain + (toGain - fromGain) * t;
			resource.volume.setVolume(this.audio.computeTargetVolume(playerId, track, gain));
			await sleep(stepMs, signal).catch(() => undefined);
		}
	}

	private register(): void {
		this.b.reg(
			"fade.in",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const resource = ctx.input?.resource as AudioResource | undefined;
				if (!playerId || !resource?.volume) return;
				const durationMs = this.resolveFadeMs(ctx.input);
				if (durationMs <= 0) {
					resource.volume.setVolume(this.audio.computeTargetVolume(playerId, ctx.input?.track, 1));
					return;
				}
				await this.rampVolume(resource, 0, 1, durationMs, playerId, ctx.input?.track, ctx.signal);
			},
			{ optional: true },
		);

		this.b.reg(
			"fade.out",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const resource = (ctx.input?.resource as AudioResource | undefined) ?? this.audio.get(playerId ?? "")?.activeResource;
				if (!playerId || !resource?.volume) return;
				const durationMs = this.resolveFadeMs(ctx.input);
				if (durationMs <= 0) {
					resource.volume.setVolume(0);
					return;
				}
				await this.rampVolume(resource, 1, 0, durationMs, playerId, ctx.input?.track, ctx.signal);
			},
			{ optional: true },
		);

		this.b.reg(
			"fade.watch",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const resource = ctx.input?.resource as AudioResource | undefined;
				const track = ctx.input?.track;
				if (!playerId || !resource || !track) return;
				if (track.isLive || !Number.isFinite(track.duration) || track.duration <= 0) return;

				const fadeMs = this.resolveFadeMs(ctx.input);
				if (fadeMs <= 0) return;

				this.detach(playerId);
				const ac = new AbortController();
				this.watchers.set(playerId, ac);

				const timer = setInterval(() => {
					if (ac.signal.aborted || resource.ended) {
						clearInterval(timer);
						this.watchers.delete(playerId);
						return;
					}
					const remainingMs = track.duration - resource.playbackDuration;
					const bufferedMs = getBufferedMs(resource);
					const streamEnded = Boolean((resource.playStream as any)?.readableEnded);
					if ((remainingMs <= fadeMs && bufferedMs <= fadeMs * 2) || (streamEnded && bufferedMs <= fadeMs)) {
						clearInterval(timer);
						this.watchers.delete(playerId);
						void this.b.try("fade.out", { playerId, resource, track, fadeMs });
					}
				}, 200);
				ac.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
			},
			{ optional: true },
		);
	}
}
