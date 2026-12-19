import { createAudioResource, StreamType } from "@discordjs/voice";
import type { Bus, BusOwner, ExecContext } from "../bus";
import type { StreamInfo, Track } from "../types";
import type { AudioController } from "./AudioController";

/**
 * Handles `tts.play` and `tts.stop` in lane `tts` (`queue` policy).
 */
export class TTSController {
	private readonly b: BusOwner;

	public constructor(
		private readonly bus: Bus,
		private readonly audio: AudioController,
	) {
		this.b = bus.owner("TTSController");
		this.bus.setDefaults("tts.play", { lane: { key: "tts", policy: "queue" } });
		this.register();
	}

	public dispose(): void {
		this.b.dispose();
	}

	private register(): void {
		this.b.reg("tts.play", async (ctx: ExecContext<{ playerId?: string; text?: string; track?: Track; stream?: StreamInfo }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return false;
			const slot = this.audio.get(playerId);
			if (!slot) return false;

			const track: Track =
				ctx.input.track ?? {
					id: `tts:${Date.now()}`,
					title: ctx.input.text ?? "TTS",
					url: `tts://${encodeURIComponent(ctx.input.text ?? "")}`,
					duration: 0,
					requestedBy: "tts",
					source: "tts",
				};

			let streamInfo = ctx.input.stream;
			if (!streamInfo) {
				const res = await ctx.try<StreamInfo>("stream.get", { playerId, track }, { mode: "first" });
				if (res.ok) streamInfo = res.value;
			}
			if (!streamInfo?.stream) return false;

			this.b.emit(playerId, "tts.started", { text: ctx.input.text, track });
			const resource = createAudioResource(streamInfo.stream, {
				inputType: streamInfo.streamType ?? StreamType.Arbitrary,
				metadata: track,
				inlineVolume: true,
			});
			resource.volume?.setVolume(this.audio.computeTargetVolume(playerId, track));
			slot.audioPlayer.play(resource);
			this.b.emit(playerId, "tts.ended", { track });
			return true;
		});

		this.b.reg("tts.stop", async (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			await ctx.exec("audio.stop", { playerId, force: true, suppressEnd: true });
			this.b.emit(playerId, "tts.ended", {});
		});
	}
}
