import { BaseExtension, Bus, Player, PlayerManager, SearchResult, Track } from "ziplayer";
import type { ExtensionContext, ExtensionSearchRequest, ExtensionStreamRequest, StreamInfo } from "ziplayer";
import type { Client } from "discord.js";
import type { InternalNode, LavalinkExtOptions, LavalinkPlayerState } from "../types/lavalink";
import { getEncoded, wait } from "./helpers";
import { NodeManager } from "./nodeManager";
import { PlayerStateManager } from "./playerStateManager";
import { TrackResolver } from "./trackResolver";
import { VoiceHandler } from "./voiceHandler";

export class lavalinkExt extends BaseExtension {
	name = "lavalinkExt";
	version = "1.0.0";
	/** Player given to the constructor (legacy form); attached once on `active()`. Not kept afterwards. */
	private pendingPlayer: Player | null = null;

	private nodeManager: NodeManager;
	private playerStateManager: PlayerStateManager;
	private trackResolver: TrackResolver;
	private voiceHandler: VoiceHandler;

	private manager?: PlayerManager;
	private client?: Client;
	private readonly options: LavalinkExtOptions;
	private userId?: string;
	private rawListener?: (packet: any) => void;
	private isReady = false;
	private updateTimer?: NodeJS.Timeout;
	private lavalinkDebug: (message: string, ...optional: any[]) => void = () => {};

	constructor(player: Player | null = null, opts: LavalinkExtOptions) {
		super();
		if (!opts || !Array.isArray(opts.nodes) || opts.nodes.length === 0) {
			throw new Error("lavalinkExt requires at least one Lavalink node configuration");
		}

		this.pendingPlayer = player;
		this.options = {
			searchPrefix: "scsearch",
			nodeSort: "players",
			requestTimeoutMs: 10_000,
			updateInterval: 5_000,
			...opts,
		};

		this.lavalinkDebug = (message: string, ...optional: any[]) =>
			this.debugLog(this.options.debug ? "debug" : "verbose", message, ...optional);

		this.nodeManager = new NodeManager(this.options);
		this.playerStateManager = new PlayerStateManager(this.options.debug ?? false);
		this.trackResolver = new TrackResolver(this.options.debug ?? false);
		this.voiceHandler = new VoiceHandler(this.options.debug ?? false);

		this.setupWebSocketEventHandlers();

		this.client = opts.client;
		this.userId = opts.userId;

		if (this.client) {
			this.bindClient(this.client);
		}
	}

	private bus?: Bus;
	private busHandlersRegistered = false;

	async active(busOrContext: any, manager?: PlayerManager): Promise<boolean> {
		if (manager && !this.manager) {
			this.manager = manager;
		}
		if (busOrContext && typeof busOrContext.on === "function") {
			this.bus = busOrContext as Bus;
			if (!this.busHandlersRegistered) {
				this.registerBusHandlers();
				this.busHandlersRegistered = true;
			}
			if (this.client) this.bindClient(this.client);
			const pending = this.pendingPlayer;
			this.pendingPlayer = null;
			if (pending) this.attachToPlayer(pending);
			this.startUpdateLoop();
			await this.initializeNodes();
			return true;
		}
		if (busOrContext?.manager && !this.manager) {
			this.manager = busOrContext.manager as PlayerManager;
		}
		const providedClient = busOrContext?.client as Client | undefined;
		if (providedClient && !this.client) {
			this.client = providedClient;
		}
		if (this.client) this.bindClient(this.client);
		const player = (busOrContext?.player as Player | undefined) || this.pendingPlayer;
		this.pendingPlayer = null;
		if (player) {
			this.attachToPlayer(player);
		}
		this.startUpdateLoop();
		await this.initializeNodes();
		return true;
	}

	async attach(playerId: string, player: Player): Promise<void> {
		this.attachToPlayer(player);
		await this.initializeNodes();
	}

	async detach(playerId: string): Promise<void> {
		const player = this.playerStateManager.getAllPlayers().find((p) => p.playerId === playerId);
		if (player) await this.detachFromPlayer(player);
	}

	async dispose(): Promise<void> {
		this.bus?.unregOwner(this.name);
		this.busHandlersRegistered = false;
		for (const player of this.playerStateManager.getAllPlayers()) {
			await this.detachFromPlayer(player).catch(() => {});
		}
		this.stopUpdateLoop();
		if (this.client && this.rawListener) this.client.off("raw", this.rawListener);
		this.rawListener = undefined;
		this.nodeManager.closeAllConnections();
	}

	private readonly guildGatewaySenders = new Map<string, (payload: any) => Promise<void> | void>();

	private resolveGatewaySender(player: Player, channel?: any): ((payload: any) => Promise<void> | void) | null {
		if (this.options.sendGatewayPayload) {
			return (payload) => this.options.sendGatewayPayload!(player.guildId, payload);
		}
		if (typeof channel?.guild?.shard?.send === "function") {
			const sender = (payload: any) => channel.guild.shard.send(payload);
			this.guildGatewaySenders.set(player.guildId, sender);
			return sender;
		}
		const guild = (this.client as any)?.guilds?.cache?.get?.(player.guildId);
		if (typeof guild?.shard?.send === "function") {
			const sender = (payload: any) => guild.shard.send(payload);
			this.guildGatewaySenders.set(player.guildId, sender);
			return sender;
		}
		const shardId = channel?.guild?.shardId ?? guild?.shardId ?? 0;
		const shard = (this.client as any)?.ws?.shards?.get?.(shardId);
		if (typeof shard?.send === "function") {
			const sender = (payload: any) => shard.send(payload);
			this.guildGatewaySenders.set(player.guildId, sender);
			return sender;
		}
		return this.guildGatewaySenders.get(player.guildId) ?? null;
	}

	private isPlayerAttached(playerId?: string): boolean {
		if (!playerId) return false;
		return Boolean(this.playerStateManager.getAllPlayers().find((p) => p.playerId === playerId));
	}

	private registerBusHandlers(): void {
		const prio = (this.priority ?? 0) * 1000;

		this.bus!.register(
			this.name,
			"conn.create",
			async (ctx) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const player = playerId ? this.manager?.get(playerId) : undefined;
				if (!player) return undefined;

				const channel = ctx.input?.channel;
				const channelId: string | null = channel?.id ?? (typeof channel === "string" ? channel : null);
				if (!channelId) return undefined;

				const sender = this.resolveGatewaySender(player, channel);
				if (!sender) return undefined;

				this.attachToPlayer(player);
				await this.initializeNodes();

				const state = this.playerStateManager.getState(player);
				if (state) {
					state.channelId = channelId;
					state.voiceUpdateSent = false;
				}

				await sender({
					op: 4,
					d: {
						guild_id: player.guildId,
						channel_id: channelId,
						self_deaf: ctx.input?.options?.selfDeaf ?? player.options.selfDeaf ?? true,
						self_mute: ctx.input?.options?.selfMute ?? player.options.selfMute ?? false,
					},
				});

				await this.playerStateManager.waitForVoice(player, this.options.requestTimeoutMs);

				const remoteConnection = {
					state: { status: "ready" },
					joinConfig: { channelId },
					destroy: () => {
						void this.destroyLavalinkPlayer(player);
						const leaveSender = this.resolveGatewaySender(player, channel);
						if (leaveSender) {
							void Promise.resolve(
								leaveSender({
									op: 4,
									d: { guild_id: player.guildId, channel_id: null, self_deaf: false, self_mute: false },
								}),
							).catch(() => {});
						}
					},
				};
				if (ctx.input) ctx.input.connection = remoteConnection;
				this.bus?.emit(playerId!, "conn.opened", { kind: "discord", channelId, remote: true });
				return remoteConnection;
			},
			{
				id: `${this.name}:conn.create`,
				stage: "main",
				priority: prio + 100,
				when: (ctx) => {
					const playerId = ctx.playerId ?? ctx.input?.playerId;
					const target = ctx.input?.channel ?? ctx.input?.connection;
					const isWeb = ctx.input?.kind === "webaudio" || Boolean(target && typeof target.attachSocket === "function");
					return !isWeb && this.isPlayerAttached(playerId);
				},
			},
		);

		this.bus!.register(
			this.name,
			"conn.destroy",
			async (ctx) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const player = playerId ? this.manager?.get(playerId) : undefined;
				if (!player) return;
				await this.destroyLavalinkPlayer(player);
				const sender = this.resolveGatewaySender(player);
				if (sender) {
					await Promise.resolve(
						sender({
							op: 4,
							d: { guild_id: player.guildId, channel_id: null, self_deaf: false, self_mute: false },
						}),
					).catch(() => {});
				}
				const state = this.playerStateManager.getState(player);
				if (state) {
					state.channelId = null;
					state.voiceState = undefined;
					state.voiceServer = undefined;
					state.voiceUpdateSent = false;
				}
			},
			{
				id: `${this.name}:conn.destroy`,
				stage: "main",
				priority: prio + 100,
				when: (ctx) => {
					const playerId = ctx.playerId ?? ctx.input?.playerId;
					return !ctx.input?.id && ctx.input?.kind !== "webaudio" && this.isPlayerAttached(playerId);
				},
			},
		);

		this.bus!.register(
			this.name,
			"search.resolve",
			async (ctx) => {
				const query = typeof ctx.input?.query === "string" ? ctx.input.query : "";
				if (!query) return undefined;
				const requestedBy = ctx.input?.requestedBy ?? ctx.input?.options?.requestedBy ?? "Unknown";
				const requesterId = typeof requestedBy === "string" ? requestedBy : (requestedBy?.id ?? "Unknown");
				try {
					const res = await this.trackResolver.searchLavalink(query, requesterId, this.nodeManager, this.options.searchPrefix);
					if (!res || !Array.isArray(res.tracks) || res.tracks.length === 0) return undefined;
					return res;
				} catch (error) {
					this.lavalinkDebug(`search.resolve error: ${(error as Error).message}`);
					return undefined;
				}
			},
			{ id: `${this.name}:search`, stage: "main", priority: prio, optional: true },
		);

		this.bus!.register(
			this.name,
			"stream.get",
			async (ctx) => {
				const playerId = ctx.playerId ?? ctx.input?.playerId;
				const track = ctx.input?.track as Track | undefined;
				const player =
					playerId ?
						(this.manager?.get(playerId) ?? this.playerStateManager.getAllPlayers().find((p) => p.playerId === playerId))
					:	undefined;
				if (!player || !track) return undefined;
				const stream = await this.provideStream({ playerId: player.playerId, bus: this.bus!, player, manager: this.manager }, {
					track,
					position: ctx.input?.position,
				} as any);
				return stream ?? undefined;
			},
			{ id: `${this.name}:stream`, stage: "main", priority: prio, optional: true },
		);
	}

	onRegister(context: ExtensionContext): void {
		if (context.player) this.attachToPlayer(context.player);
		this.startUpdateLoop();
	}

	async onDestroy(context: ExtensionContext): Promise<void> {
		if (context.player) await this.detachFromPlayer(context.player);
		if (this.playerStateManager.getAllPlayers().length > 0) return;

		this.stopUpdateLoop();
		if (this.client && this.rawListener) this.client.off("raw", this.rawListener);
		this.rawListener = undefined;
		this.nodeManager.closeAllConnections();
	}

	private bindClient(client: Client): void {
		if (this.client && this.client !== client) return;
		this.client = client;
		if (this.rawListener) return;
		if (!this.userId && client.user?.id) {
			this.userId = client.user.id;
		}
		this.rawListener = (packet) => {
			this.voiceHandler.handleRawEvent(packet, this.userId!, this.playerStateManager, this.nodeManager);
		};
		client.on("raw", this.rawListener);
	}

	private setupWebSocketEventHandlers(): void {
		this.nodeManager.onWebSocketEvent("playerUpdate", (node, message) => {
			this.handleWebSocketPlayerUpdate(node, message);
		});
		this.nodeManager.onWebSocketEvent("TrackStartEvent", (node, message) => {
			this.handleWebSocketTrackStart(node, message);
		});
		this.nodeManager.onWebSocketEvent("TrackEndEvent", (node, message) => {
			this.handleWebSocketTrackEnd(node, message);
		});
		this.nodeManager.onWebSocketEvent("TrackExceptionEvent", (node, message) => {
			this.handleWebSocketTrackException(node, message);
		});
		this.nodeManager.onWebSocketEvent("TrackStuckEvent", (node, message) => {
			this.handleWebSocketTrackStuck(node, message);
		});
		this.nodeManager.onWebSocketEvent("WebSocketClosedEvent", (node, message) => {
			this.handleWebSocketClosed(node, message);
		});
	}

	private async initializeNodes(): Promise<void> {
		this.lavalinkDebug("Initializing nodes");
		if (this.isReady) return;
		if (!this.userId && !this.client?.user?.id) return;
		if (!this.userId && this.client?.user?.id) {
			this.userId = this.client.user.id;
		}
		if (!this.userId) return;
		this.isReady = true;

		await this.nodeManager.initializeConnections(this.userId, this.options.clientName ?? `ziplayer-extension/${this.version}`);
	}

	private startUpdateLoop(): void {
		if (this.updateTimer) return;
		const interval = this.options.updateInterval ?? 30_000;
		this.updateTimer = setInterval(() => {
			this.updateAllPlayers().catch((error) => this.lavalinkDebug("Update loop error", error));
		}, interval);
	}

	private stopUpdateLoop(): void {
		if (this.updateTimer) {
			clearInterval(this.updateTimer);
			this.updateTimer = undefined;
		}
	}

	private handleWebSocketPlayerUpdate(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		state.lastPosition = message.state.position ?? 0;
		this.lavalinkDebug(
			`WebSocket player update for guild ${message.guildId}: position=${message.state.position}, connected=${message.state.connected}`,
		);
	}

	private handleWebSocketTrackStart(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;
		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		const track = this.trackResolver.resolveTrackFromLavalink(player, message.track);
		if (track) {
			state.track = track;
			state.playing = true;
			state.paused = false;
			this.lavalinkDebug(`[WS] TrackStart for ${player.guildId}: ${track.title}`);
		}
	}

	private handleWebSocketTrackEnd(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		const reason = String(message.reason ?? "").toLowerCase();
		this.lavalinkDebug(`[WS] TrackEnd for ${player.guildId} on ${node.identifier}: reason=${message.reason}`);

		const track = state.track;
		state.track = null;
		state.playing = false;

		if (reason === "finished" || reason === "loadfailed") {
			if (this.bus) {
				void this.bus
					.try(
						"remote.end",
						{ playerId: player.playerId, player: player.handle(), track, reason: message.reason },
						{ playerId: player.playerId },
					)
					.catch((err: Error) => this.lavalinkDebug(`remote.end error for ${player.guildId}: ${err.message}`));
			} else {
				if (track) player.emit("trackEnd", track);
				if (!state.skipNext) {
					void (player as any)
						.playNext()
						.catch((err: Error) => this.lavalinkDebug(`playNext error for ${player.guildId}: ${err.message}`));
				}
			}
			state.skipNext = false;
		} else if (reason === "stopped" || reason === "replaced" || reason === "cleanup") {
			state.paused = false;
		}
	}

	private handleWebSocketTrackException(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		const error = new Error(message.exception?.message || "Track exception occurred");
		if (this.bus) {
			this.bus.emit(player.playerId, "track.error", { error, track: state.track });
		} else {
			player.emit("playerError", error, state.track);
		}
		this.lavalinkDebug(`WebSocket track exception for guild ${message.guildId}:`, message.exception);
	}

	private handleWebSocketTrackStuck(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		const error = new Error(`Track stuck: threshold exceeded ${message.thresholdMs}ms`);
		if (this.bus) {
			this.bus.emit(player.playerId, "track.error", { error, track: state.track });
		} else {
			player.emit("playerError", error, state.track);
		}
		this.lavalinkDebug(`WebSocket track stuck for guild ${message.guildId}: threshold=${message.thresholdMs}ms`);
	}

	private handleWebSocketClosed(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		const error = new Error(`WebSocket closed: ${message.code} ${message.reason}`);
		if (this.bus) {
			this.bus.emit(player.playerId, "track.error", { error, track: state.track });
		} else {
			player.emit("playerError", error, state.track);
		}
		this.lavalinkDebug(`WebSocket closed for guild ${message.guildId}: ${message.code} ${message.reason}`);
	}

	private async updateAllPlayers(): Promise<void> {
		for (const player of this.playerStateManager.getAllPlayers()) {
			const state = this.playerStateManager.getState(player);
			if (!state?.node?.connected || !state?.node?.wsConnected) continue;

			try {
				await this.updateNodePlayerState(player, state);
			} catch (error) {
				this.lavalinkDebug(`Failed to update player ${player.guildId}`, error);
			}
		}
	}

	private async updateNodePlayerState(player: Player, state: LavalinkPlayerState): Promise<void> {
		if (!state.node || !state.node.wsConnected) return;
		const node = state.node;

		try {
			const playerInfo = await this.nodeManager.getPlayerInfo(node, player.guildId);

			if (!playerInfo) {
				state.playing = false;
				state.paused = false;
				state.track = null;
				return;
			}

			if (state.playing && playerInfo.paused !== state.paused) {
				state.paused = playerInfo.paused;
				if (state.track) {
					if (playerInfo.paused) {
						player.emit("playerPause", state.track);
					} else {
						player.emit("playerResume", state.track);
					}
				}
			}

			if (playerInfo.volume !== undefined && playerInfo.volume !== state.volume) {
				state.volume = playerInfo.volume;
				player.setVolume(playerInfo.volume);
			}
		} catch (error) {
			if (error instanceof Error && error.message.includes("404")) {
				state.node.players.delete(player.guildId);
				state.node = undefined;
			}
			return;
		}
	}

	private attachToPlayer(player: Player): void {
		if (!player) return;
		this.playerStateManager.attachPlayer(player);

		if (!this.manager) {
			this.manager = (player as any).manager as PlayerManager | undefined;
		}
	}

	private async detachFromPlayer(player: Player): Promise<void> {
		const state = this.playerStateManager.getState(player);
		if (state) {
			await this.destroyLavalinkPlayer(player);
		}
		this.playerStateManager.detachPlayer(player);
		this.guildGatewaySenders.delete(player.guildId);
		(player as any).exitRemoteMode?.();
	}

	async provideSearch(_context: ExtensionContext, payload: ExtensionSearchRequest): Promise<SearchResult | null> {
		try {
			return await this.trackResolver.searchLavalink(
				payload.query,
				payload.requestedBy,
				this.nodeManager,
				this.options.searchPrefix,
			);
		} catch (error) {
			this.lavalinkDebug(`provideSearch error: ${(error as Error).message}`);
			return null;
		}
	}

	async provideStream(context: ExtensionContext, payload: ExtensionStreamRequest): Promise<StreamInfo | null> {
		const player = context.player;
		const track = payload.track;
		if (!player) return null;

		this.attachToPlayer(player);
		await this.initializeNodes();

		const preferredNodeId = (track as any)?.metadata?.lavalink?.node as string | null | undefined;
		let node: InternalNode;
		try {
			node = await this.ensureNodeForPlayer(player, preferredNodeId);
		} catch {
			return null;
		}

		try {
			await this.trackResolver.ensureTrackEncoded(player, track, track.requestedBy ?? "Unknown", this.nodeManager);
		} catch (err) {
			this.lavalinkDebug(`provideStream: encode failed for ${track.title}: ${(err as Error).message}`);
			return null;
		}

		const encoded = getEncoded(track);
		if (!encoded) return null;

		const boundNode = node;
		const initialPosition =
			typeof (payload as any)?.position === "number" && (payload as any).position > 0 ?
				Math.floor((payload as any).position)
			:	undefined;

		const handle: NonNullable<StreamInfo["handle"]> = {
			play: async () => {
				const s = this.playerStateManager.getState(player);
				if (!s) return;

				if (!s.voiceUpdateSent && s.voiceState?.sessionId && s.voiceServer?.token && s.voiceServer?.endpoint) {
					await this.nodeManager.updatePlayer(boundNode, player.guildId, {
						voice: {
							token: s.voiceServer.token,
							endpoint: s.voiceServer.endpoint,
							sessionId: s.voiceState.sessionId,
							channelId: s.channelId ?? s.voiceState.channelId,
						},
					});
					s.voiceUpdateSent = true;
					await wait(300);
				}

				await this.nodeManager.updatePlayer(boundNode, player.guildId, {
					track: { encoded },
					paused: false,
					volume: player.volume ?? 100,
					...(initialPosition !== undefined ? { position: initialPosition } : {}),
				});

				s.playing = true;
				s.paused = false;
				s.track = track;
				s.lastPosition = initialPosition ?? 0;
			},

			pause: async () => {
				const s = this.playerStateManager.getState(player);
				if (!s?.node) return;
				s.paused = true;
				await this.nodeManager.updatePlayer(s.node, player.guildId, { paused: true }).catch(() => {});
			},

			resume: async () => {
				const s = this.playerStateManager.getState(player);
				if (!s?.node) return;
				s.paused = false;
				await this.nodeManager.updatePlayer(s.node, player.guildId, { paused: false }).catch(() => {});
			},

			stop: async () => {
				const s = this.playerStateManager.getState(player);
				if (s) {
					s.playing = false;
					s.paused = false;
					s.track = null;
					s.lastPosition = 0;
				}
				await this.nodeManager.updatePlayer(boundNode, player.guildId, {
					track: { encoded: null },
					paused: false,
					volume: player.volume ?? 100,
				});
			},

			seek: async (position: number) => {
				const s = this.playerStateManager.getState(player);
				if (!s?.node) return;
				s.lastPosition = position;
				await this.nodeManager.updatePlayer(s.node, player.guildId, { position }).catch(() => {});
			},

			setVolume: async (volume: number) => {
				const s = this.playerStateManager.getState(player);
				if (!s?.node) return;
				s.volume = volume;
				await this.nodeManager.updatePlayer(s.node, player.guildId, { volume }).catch(() => {});
			},

			destroy: async () => {
				await this.destroyLavalinkPlayer(player).catch(() => {});
			},

			getPosition: () => this.playerStateManager.getState(player)?.lastPosition ?? 0,
		};

		return { track, streamType: "arbitrary" as StreamInfo["streamType"], type: "arbitrary", remote: true, handle };
	}

	private async ensureNodeForPlayer(player: Player, preferredNodeId?: string | null): Promise<any> {
		let state = this.playerStateManager.getState(player);
		if (!state) {
			this.attachToPlayer(player);
			state = this.playerStateManager.getState(player);
		}
		if (!state) throw new Error("Missing player state");

		if (preferredNodeId) {
			const preferred = this.nodeManager.getNode(preferredNodeId);
			if (preferred && preferred.connected && preferred.wsConnected && preferred.sessionId) {
				if (state.node && state.node !== preferred) {
					await this.destroyLavalinkPlayer(player).catch(() => {});
				}
				if (state.node !== preferred) {
					this.playerStateManager.setPlayerNode(player, preferred);
					this.lavalinkDebug(`Assigned preferred node ${preferred.identifier} to guild ${player.guildId}`);
				}
				return preferred;
			}
		}

		let node = state.node;
		const needsNewNode = !node || !node.connected || !node.wsConnected || !node.sessionId;

		if (needsNewNode) {
			const picked = this.nodeManager.selectNode(this.options.nodeSort);
			if (!picked) throw new Error("No Lavalink nodes available");
			node = picked;
			this.playerStateManager.setPlayerNode(player, node);
			this.lavalinkDebug(`Assigned node ${node.identifier} to guild ${player.guildId}`);
		}

		return node;
	}

	private async destroyLavalinkPlayer(player: Player): Promise<void> {
		const state = this.playerStateManager.getState(player);
		if (!state?.node) return;

		try {
			await this.nodeManager.updatePlayer(state.node, player.guildId, {
				track: { encoded: null },
				paused: false,
			});

			await new Promise((resolve) => setTimeout(resolve, 100));

			await this.nodeManager.destroyPlayer(state.node, player.guildId);
		} catch (error) {
			this.lavalinkDebug(`Failed to destroy Lavalink player for ${player.guildId}`, error);
		} finally {
			state.track = null;
			state.playing = false;
			state.paused = false;
		}
	}
}

export { WebSocketHandler } from "./webSocketHandler";
export { PlayerStateManager } from "./playerStateManager";
export { NodeManager } from "./nodeManager";
export { TrackResolver } from "./trackResolver";
export { VoiceHandler } from "./voiceHandler";
export { isTrack, isUrl, wait, getEncoded, createDebugLogger } from "./helpers";
