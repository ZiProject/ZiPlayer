import {
	AudioPlayer,
	AudioPlayerStatus,
	entersState,
	getVoiceConnection,
	joinVoiceChannel,
	PlayerSubscription,
	VoiceConnection,
	VoiceConnectionDisconnectReason,
	VoiceConnectionStatus,
} from "@discordjs/voice";
import type { Bus, ExecContext } from "../bus";
import { WebAudioConnection } from "../output/WebAudioConnection";
import type { PlayerOptions, VoiceChannel } from "../types";
import { PLAYER_DEFAULTS } from "../utils/constants";
import type { PlayFlowState } from "./types";

export interface ConnectionSlot {
	discord: VoiceConnection | null;
	discordSub: PlayerSubscription | null;
	webAudio: Map<string, WebAudioConnection>;
	audioPlayer: AudioPlayer | null;
	/** Set while TTS owns the connection, so a reconnect does not hand it back to the music player. */
	speechPlayer?: AudioPlayer | null;
	channel: VoiceChannel | null;
	selfDeaf: boolean;
	selfMute: boolean;
	group: string;
	readyTimeoutMs: number;
	connectRetries: number;
}

function isWebAudioConnection(value: unknown): value is WebAudioConnection {
	return Boolean(value && typeof value === "object" && value instanceof WebAudioConnection);
}

/**
 * Manages per-player connections: at most 1 Discord `VoiceConnection` + N `WebAudioConnection`s.
 */
export class ConnectionController {
	private readonly slots = new Map<string, ConnectionSlot>();
	private forward?: { getLeaderId(playerId: string): string | null };

	public constructor(private readonly bus: Bus) {
		this.register();
	}

	public setForward(forward: { getLeaderId(playerId: string): string | null }): void {
		this.forward = forward;
	}

	public attach(
		playerId: string,
		opts: {
			audioPlayer?: AudioPlayer;
			options?: Pick<PlayerOptions, "selfDeaf" | "selfMute" | "group">;
			readyTimeoutMs?: number;
			connectRetries?: number;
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
				selfDeaf: opts.options?.selfDeaf ?? PLAYER_DEFAULTS.selfDeaf,
				selfMute: opts.options?.selfMute ?? PLAYER_DEFAULTS.selfMute,
				group: opts.options?.group ?? PLAYER_DEFAULTS.group,
				readyTimeoutMs: opts.readyTimeoutMs ?? 20_000,
				connectRetries: opts.connectRetries ?? 1,
			};
			this.slots.set(playerId, slot);
		} else {
			if (opts.audioPlayer) slot.audioPlayer = opts.audioPlayer;
			if (opts.options?.selfDeaf !== undefined) slot.selfDeaf = opts.options.selfDeaf;
			if (opts.options?.selfMute !== undefined) slot.selfMute = opts.options.selfMute;
			if (opts.options?.group !== undefined) slot.group = opts.options.group;
			if (opts.readyTimeoutMs !== undefined) slot.readyTimeoutMs = opts.readyTimeoutMs;
			if (opts.connectRetries !== undefined) slot.connectRetries = opts.connectRetries;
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
		this.bus.unregOwner("ConnectionController");
		for (const playerId of [...this.slots.keys()]) {
			this.detach(playerId);
		}
	}

	private destroyDiscord(playerId: string, slot: ConnectionSlot, silent = false, replacing = false): void {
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
			this.bus.emit(
				playerId,
				"conn.closed",
				{ kind: "discord", ...(replacing ? { replacing: true } : {}) },
				"ConnectionController",
			);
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
			this.bus.emit(playerId, "conn.closed", { kind: "webaudio", id }, "ConnectionController");
		}
	}

	private ensureDiscordSubscribed(slot: ConnectionSlot, targetPlayer?: AudioPlayer): void {
		const player = targetPlayer ?? slot.audioPlayer;
		if (!slot.discord || !player) return;
		if (typeof (slot.discord as any).subscribe !== "function") return;
		if (slot.discordSub) return;
		slot.discordSub = slot.discord.subscribe(player) ?? null;
	}

	private async waitForReady(connection: VoiceConnection, timeoutMs: number): Promise<void> {
		if (connection.state.status === VoiceConnectionStatus.Ready) return;
		if (connection.state.status === VoiceConnectionStatus.Destroyed) {
			throw new Error("Voice connection was destroyed before becoming ready");
		}

		const ac = new AbortController();
		let destroyed = false;
		const timer = setTimeout(() => {
			ac.abort(new Error(`Voice connection did not become ready within ${timeoutMs}ms`));
		}, timeoutMs);
		const onDestroyed = () => {
			destroyed = true;
			ac.abort(new Error("Voice connection was destroyed before becoming ready"));
		};
		connection.once(VoiceConnectionStatus.Destroyed, onDestroyed);

		try {
			await entersState(connection, VoiceConnectionStatus.Ready, ac.signal);
		} catch (err) {
			if (destroyed) {
				throw new Error("Voice connection was destroyed before becoming ready", { cause: err });
			}
			throw err;
		} finally {
			clearTimeout(timer);
			connection.off(VoiceConnectionStatus.Destroyed, onDestroyed);
		}
	}

	private async connectDiscordOnce(
		playerId: string,
		slot: ConnectionSlot,
		channel: VoiceChannel,
		options?: any,
	): Promise<VoiceConnection> {
		this.destroyDiscord(playerId, slot, false, true);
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
			selfDeaf: options?.selfDeaf ?? slot.selfDeaf,
			selfMute: options?.selfMute ?? slot.selfMute,
		});

		slot.discord = connection;
		slot.channel = channel;

		connection.on("error", (err) => {
			if (slot.discord !== connection) return;
			this.bus.logLine(
				"debug",
				"[ConnectionController] " + `discord voice error (player=${playerId}, channel=${channel.id}): ${err?.message ?? err}`,
			);
			this.bus.emit(playerId, "conn.error", { kind: "discord", error: err }, "ConnectionController");
		});

		connection.on(VoiceConnectionStatus.Disconnected, async (_oldState, newState: any) => {
			if (slot.discord !== connection) return;
			const reasonCode = newState?.reason;
			const reasonName =
				typeof reasonCode === "number" ? (VoiceConnectionDisconnectReason[reasonCode] ?? String(reasonCode)) : "unknown";
			const closeCode = newState?.closeCode;
			const detail = `reason=${reasonName}${closeCode !== undefined ? `, closeCode=${closeCode}` : ""}`;
			this.bus.logLine(
				"debug",
				"[ConnectionController] " + `discord voice disconnected (player=${playerId}, channel=${channel.id}, ${detail})`,
			);

			try {
				await Promise.race([
					entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
					entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
				]);
			} catch {
				if (slot.discord === connection) {
					this.bus.logLine(
						"debug",
						"[ConnectionController] " +
							`discord voice disconnect recovery failed; destroying connection (player=${playerId}, ${detail})`,
					);
					this.destroyDiscord(playerId, slot);
				}
			}
		});

		connection.once(VoiceConnectionStatus.Destroyed, () => {
			if (slot.discord === connection) {
				slot.discordSub = null;
				slot.discord = null;
				slot.channel = null;
				this.bus.emit(playerId, "conn.closed", { kind: "discord" }, "ConnectionController");
			}
		});

		try {
			await this.waitForReady(connection, slot.readyTimeoutMs);
		} catch (err) {
			if (slot.discord === connection) {
				this.destroyDiscord(playerId, slot);
			} else {
				try {
					if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
				} catch {}
			}
			throw err;
		}

		return connection;
	}

	private register(): void {
		this.bus.on("player.created", (payload: any, meta) => {
			if (!meta.playerId) return;
			this.attach(meta.playerId, {
				audioPlayer: payload?.audioPlayer ?? payload?.player?.audioPlayer,
				options: payload?.options,
			});
		});

		// Discord voice connection factory
		this.bus.register(
			"ConnectionController",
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

				const maxRetries = Math.max(0, (ctx.input?.options as any)?.connectRetries ?? slot.connectRetries);
				let connection: VoiceConnection | undefined;
				for (let attempt = 0; attempt <= maxRetries; attempt++) {
					try {
						connection = await this.connectDiscordOnce(playerId, slot, channel, ctx.input?.options);
						break;
					} catch (err: any) {
						const canRetry = attempt < maxRetries && this.slots.has(playerId);
						if (!canRetry) throw err;
						this.bus.logLine(
							"debug",
							"[ConnectionController] " +
								`discord voice initial connect failed, retrying (${attempt + 1}/${maxRetries}) (player=${playerId}, channel=${channel.id}): ${err?.message ?? err}`,
						);
						await new Promise((resolve) => setTimeout(resolve, 150));
					}
				}

				ctx.input.connection = connection;
				this.bus.emit(playerId, "conn.opened", { kind: "discord", channelId: channel.id }, "ConnectionController");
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
		this.bus.register(
			"ConnectionController",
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
				this.bus.emit(playerId, "conn.opened", { kind: "webaudio", id }, "ConnectionController");
				return wa;
			},
			{
				id: "conn.create:webaudio",
				when: (ctx) => ctx.input?.kind === "webaudio" || isWebAudioConnection(ctx.input?.channel ?? ctx.input?.connection),
			},
		);

		// Capture remote Discord connections created by extensions (e.g. lavalinkExt)
		this.bus.register(
			"ConnectionController",
			"conn.create",
			(ctx: ExecContext<PlayFlowState>) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				if (!playerId) return undefined;
				const conn = ctx.input?.connection;
				if (!conn || isWebAudioConnection(conn)) return undefined;
				const slot = this.attach(playerId);
				if (slot.discord !== conn) {
					this.destroyDiscord(playerId, slot, false, true);
					slot.discord = conn;
					slot.channel = (ctx.input?.channel as VoiceChannel | undefined) ?? null;
				}
				return conn;
			},
			{ id: "conn.create:remote-after", stage: "after", priority: -100 },
		);

		this.bus.register("ConnectionController", "conn.subscribe", (ctx: ExecContext<PlayFlowState>) => {
			const playerId = ctx.playerId ?? ctx.input?.playerId;
			if (!playerId) return;
			const slot = this.slots.get(playerId);
			if (!slot || !slot.audioPlayer) return;
			const leaderId = this.forward?.getLeaderId(playerId) ?? null;
			const targetPlayer =
				slot.speechPlayer ?? (leaderId ? this.slots.get(leaderId)?.audioPlayer : undefined) ?? slot.audioPlayer;
			const conn = ctx.input?.connection;
			if (isWebAudioConnection(conn)) {
				conn.subscribe(targetPlayer);
				return true;
			}
			this.ensureDiscordSubscribed(slot, targetPlayer);
			for (const wa of slot.webAudio.values()) {
				wa.subscribe(targetPlayer);
			}
			const isRemoteDiscord = Boolean(slot.discord && typeof (slot.discord as any).subscribe !== "function");
			return Boolean(slot.discordSub || isRemoteDiscord || slot.webAudio.size > 0);
		});

		this.bus.register(
			"ConnectionController",
			"conn.destroy",
			(ctx: ExecContext<{ playerId?: string; id?: string; kind?: string; silent?: boolean }>) => {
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
						this.bus.emit(playerId, "conn.closed", { kind: "webaudio", id }, "ConnectionController");
					}
					return;
				}
				if (ctx.input?.kind === "discord") {
					this.destroyDiscord(playerId, slot, silent);
					return;
				}
				this.destroyAll(playerId, silent);
			},
		);
	}
}
