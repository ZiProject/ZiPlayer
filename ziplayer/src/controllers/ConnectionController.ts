import {
	AudioPlayer,
	AudioPlayerStatus,
	entersState,
	getVoiceConnection,
	joinVoiceChannel,
	PlayerSubscription,
	VoiceConnection,
	VoiceConnectionStatus,
} from "@discordjs/voice";
import type { Bus, BusOwner, ExecContext } from "../bus";
import { WebAudioConnection } from "../output/WebAudioConnection";
import type { PlayerOptions, VoiceChannel } from "../types";
import type { PlayFlowState } from "./types";

export interface ConnectionSlot {
	discord: VoiceConnection | null;
	discordSub: PlayerSubscription | null;
	webAudio: Map<string, WebAudioConnection>;
	audioPlayer: AudioPlayer | null;
	channel: VoiceChannel | null;
	selfDeaf: boolean;
	selfMute: boolean;
	group: string;
	readyTimeoutMs: number;
}

function isWebAudioConnection(value: unknown): value is WebAudioConnection {
	return Boolean(value && typeof value === "object" && value instanceof WebAudioConnection);
}

/**
 * Manages per-player connections: at most 1 Discord `VoiceConnection` + N `WebAudioConnection`s.
 */
export class ConnectionController {
	private readonly b: BusOwner;
	private readonly slots = new Map<string, ConnectionSlot>();

	public constructor(private readonly bus: Bus) {
		this.b = bus.owner("ConnectionController");
		this.register();
	}

	public attach(
		playerId: string,
		opts: {
			audioPlayer?: AudioPlayer;
			options?: Pick<PlayerOptions, "selfDeaf" | "selfMute" | "group">;
			readyTimeoutMs?: number;
		} = {},
	): ConnectionSlot {
		let slot = this.slots.get(playerId);
		if (!slot) {
			slot = {
				discord: null,
				discordSub: null,
				webAudio: new Map(),
				audioPlayer: opts.audioPlayer ?? null,
				channel: null,
				selfDeaf: opts.options?.selfDeaf ?? true,
				selfMute: opts.options?.selfMute ?? false,
				group: opts.options?.group ?? "default",
				readyTimeoutMs: opts.readyTimeoutMs ?? 20_000,
			};
			this.slots.set(playerId, slot);
		} else {
			if (opts.audioPlayer) slot.audioPlayer = opts.audioPlayer;
			if (opts.options?.selfDeaf !== undefined) slot.selfDeaf = opts.options.selfDeaf;
			if (opts.options?.selfMute !== undefined) slot.selfMute = opts.options.selfMute;
			if (opts.options?.group !== undefined) slot.group = opts.options.group;
		}
		return slot;
	}

	public get(playerId: string): ConnectionSlot | undefined {
		return this.slots.get(playerId);
	}

	public getDiscordConnection(playerId: string): VoiceConnection | null {
		return this.slots.get(playerId)?.discord ?? null;
	}

	public getWebAudioConnections(playerId: string): WebAudioConnection[] {
		const slot = this.slots.get(playerId);
		return slot ? [...slot.webAudio.values()] : [];
	}

	public detach(playerId: string): void {
		this.destroyAll(playerId);
		this.slots.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const slot = this.slots.get(oldId);
		if (!slot) return;
		this.slots.delete(oldId);
		this.slots.set(newId, slot);
	}

	public dispose(): void {
		this.b.dispose();
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private destroyDiscord(playerId: string, slot: ConnectionSlot, silent = false): void {
		if (slot.discordSub) {
			try {
				slot.discordSub.unsubscribe();
			} catch {}
			slot.discordSub = null;
		}
		if (slot.discord) {
			const conn = slot.discord;
			slot.discord = null;
			try {
				if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy(!silent);
			} catch {}
			this.b.emit(playerId, "conn.closed", { kind: "discord" });
		}
		slot.channel = null;
	}

	private destroyAll(playerId: string, silent = false): void {
		const slot = this.slots.get(playerId);
		if (!slot) return;
		this.destroyDiscord(playerId, slot, silent);
		for (const [id, wa] of slot.webAudio.entries()) {
			try {
				wa.destroy();
			} catch {}
			slot.webAudio.delete(id);
			this.b.emit(playerId, "conn.closed", { kind: "webaudio", id });
		}
	}

	private ensureDiscordSubscribed(slot: ConnectionSlot): void {
		if (!slot.discord || !slot.audioPlayer) return;
		if (typeof (slot.discord as any).subscribe !== "function") return;
		if (slot.discordSub) return;
		slot.discordSub = slot.discord.subscribe(slot.audioPlayer) ?? null;
	}

	private register(): void {
		this.b.on("player.created", (payload: any, meta) => {
			if (!meta.playerId) return;
			this.attach(meta.playerId, {
				audioPlayer: payload?.audioPlayer ?? payload?.player?.audioPlayer,
				options: payload?.options,
			});
		});

		// Discord voice connection factory
		this.b.reg(
			"conn.create",
			async (ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return undefined;
				const slot = this.attach(playerId);
				const channel = ctx.input?.channel as VoiceChannel | undefined;
				if (!channel || !channel.guild?.voiceAdapterCreator) return undefined;

				if (slot.discord && slot.channel?.id === channel.id && slot.discord.state.status === VoiceConnectionStatus.Ready) {
					ctx.input.connection = slot.discord;
					return slot.discord;
				}

				this.destroyDiscord(playerId, slot);
				const guildId = channel.guildId || playerId;
				const existing = getVoiceConnection(guildId, slot.group);
				if (existing) {
					try {
						existing.destroy();
					} catch {}
				}

				const connection = joinVoiceChannel({
					channelId: channel.id,
					guildId,
					adapterCreator: channel.guild.voiceAdapterCreator,
					group: slot.group,
					selfDeaf: (ctx.input?.options as any)?.selfDeaf ?? slot.selfDeaf,
					selfMute: (ctx.input?.options as any)?.selfMute ?? slot.selfMute,
				});

				slot.discord = connection;
				slot.channel = channel;

				connection.on("error", (err) => {
					if (slot.discord !== connection) return;
					this.b.emit(playerId, "conn.error", { kind: "discord", error: err });
				});

				connection.on(VoiceConnectionStatus.Disconnected, async () => {
					if (slot.discord !== connection) return;
					try {
						await Promise.race([
							entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
							entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
						]);
					} catch {
						if (slot.discord === connection) this.destroyDiscord(playerId, slot);
					}
				});

				connection.once(VoiceConnectionStatus.Destroyed, () => {
					if (slot.discord === connection) {
						slot.discordSub = null;
						slot.discord = null;
						slot.channel = null;
						this.b.emit(playerId, "conn.closed", { kind: "discord" });
					}
				});

				try {
					await entersState(connection, VoiceConnectionStatus.Ready, slot.readyTimeoutMs);
				} catch (err) {
					this.destroyDiscord(playerId, slot);
					throw err;
				}

				ctx.input.connection = connection;
				this.b.emit(playerId, "conn.opened", { kind: "discord", channelId: channel.id });
				return connection;
			},
			{
				id: "conn.create:discord",
				when: (ctx) =>
					ctx.input?.kind === "discord" ||
					(!ctx.input?.kind && !isWebAudioConnection(ctx.input?.channel ?? ctx.input?.connection)),
			},
		);

		let webAudioSeq = 0;
		// WebAudio connection factory
		this.b.reg(
			"conn.create",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return undefined;
				const slot = this.attach(playerId);
				const wa = (ctx.input?.connection ?? ctx.input?.channel) as WebAudioConnection;
				if (!isWebAudioConnection(wa)) return undefined;
				let existingId: string | undefined;
				for (const [k, v] of slot.webAudio.entries()) {
					if (v === wa) {
						existingId = k;
						break;
					}
				}
				const id = existingId ?? `wa-${++webAudioSeq}`;
				slot.webAudio.set(id, wa);
				ctx.input.connection = wa;
				ctx.input.connectionId = id;
				this.b.emit(playerId, "conn.opened", { kind: "webaudio", id });
				return wa;
			},
			{
				id: "conn.create:webaudio",
				when: (ctx) => ctx.input?.kind === "webaudio" || isWebAudioConnection(ctx.input?.channel ?? ctx.input?.connection),
			},
		);

		// Capture remote Discord connections created by extensions (e.g. lavalinkExt)
		this.b.reg(
			"conn.create",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return undefined;
				const conn = ctx.input?.connection;
				if (!conn || isWebAudioConnection(conn)) return undefined;
				const slot = this.attach(playerId);
				if (slot.discord !== conn) {
					this.destroyDiscord(playerId, slot);
					slot.discord = conn;
					slot.channel = (ctx.input?.channel as VoiceChannel | undefined) ?? null;
				}
				return conn;
			},
			{ id: "conn.create:remote-after", stage: "after", priority: -100 },
		);

		this.b.reg("conn.subscribe", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (!slot || !slot.audioPlayer) return;
			const conn = ctx.input?.connection;
			if (isWebAudioConnection(conn)) {
				conn.subscribe(slot.audioPlayer);
				return true;
			}
			this.ensureDiscordSubscribed(slot);
			for (const wa of slot.webAudio.values()) {
				wa.subscribe(slot.audioPlayer);
			}
			const isRemoteDiscord = Boolean(slot.discord && typeof (slot.discord as any).subscribe !== "function");
			return Boolean(slot.discordSub || isRemoteDiscord || slot.webAudio.size > 0);
		});

		this.b.reg("conn.destroy", (ctx: ExecContext<{ playerId?: string; id?: string; kind?: string; silent?: boolean }>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (!slot) return;
			const silent = Boolean(ctx.input?.silent);
			const id = ctx.input?.id;
			if (id) {
				const wa = slot.webAudio.get(id);
				if (wa) {
					try {
						wa.destroy();
					} catch {}
					slot.webAudio.delete(id);
					this.b.emit(playerId, "conn.closed", { kind: "webaudio", id });
				}
				return;
			}
			if (ctx.input?.kind === "discord") {
				this.destroyDiscord(playerId, slot, silent);
				return;
			}
			this.destroyAll(playerId, silent);
		});
	}
}
