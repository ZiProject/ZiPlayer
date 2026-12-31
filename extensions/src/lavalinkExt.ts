import { BaseExtension, Bus, Player, PlayerManager, Track, SearchResult, Requester } from "ziplayer";
import axios from "axios";

import type { ExtensionContext, ExtensionSearchRequest, ExtensionStreamRequest, StreamInfo } from "ziplayer";

import type { Client } from "discord.js";
import type {
	InternalNode,
	LavalinkNodeOptions,
	LavalinkExtOptions,
	LavalinkPlayerState,
	LavalinkWebSocketMessage,
	LavalinkReadyMessage,
	LavalinkStatsMessage,
	LavalinkPlayerUpdateMessage,
	LavalinkEventMessage,
	LavalinkRawTrack,
	LavalinkPlaylistData,
	VoiceServerRawEvent,
} from "./types/lavalink";

import WebSocket from "ws";

export class WebSocketHandler {
	private debug: (message: string, ...optional: any[]) => void;
	private eventCallbacks: Map<string, ((node: InternalNode, data: any) => void)[]> = new Map();

	constructor(debug: boolean) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!debug) return;
			const formatted = `[WebSocketHandler] ${message}`;
			console.log(formatted, ...optional);
		};
	}

	async connectWebSocket(node: InternalNode, userId: string, clientName: string): Promise<void> {
		if (!userId) {
			throw new Error("User ID is required for WebSocket connection");
		}

		const secure = node.secure ?? true;
		const port = node.port ?? (secure ? 443 : 2333);
		const wsProtocol = secure ? "wss" : "ws";
		const wsURL = `${wsProtocol}://${node.host}:${port}/v4/websocket`;

		const headers = {
			Authorization: node.password,
			"User-Id": userId,
			"Client-Name": clientName,
			...(node.sessionId && { "Session-Id": node.sessionId }),
		};

		return new Promise((resolve, reject) => {
			const ws = new WebSocket(wsURL, { headers });
			node.ws = ws;

			ws.on("open", () => {
				this.debug(`WebSocket connected to ${node.identifier}`);
				node.wsConnected = true;
				node.wsReconnectAttempts = 0;
			});

			ws.on("message", (data: Buffer) => {
				try {
					const message = JSON.parse(data.toString()) as LavalinkWebSocketMessage;
					this.handleWebSocketMessage(node, message);
				} catch (error) {
					this.debug(`Failed to parse WebSocket message from ${node.identifier}`, error);
				}
			});

			ws.on("close", (code: number, reason: Buffer) => {
				this.debug(`WebSocket closed for ${node.identifier}: ${code} ${reason.toString()}`);
				node.wsConnected = false;
				node.ws = undefined;

				// Auto-reconnect if not manually closed
				if (code !== 1000 && node.wsReconnectAttempts < node.maxReconnectAttempts) {
					node.wsReconnectAttempts++;
					this.debug(
						`Attempting to reconnect WebSocket for ${node.identifier} (${node.wsReconnectAttempts}/${node.maxReconnectAttempts})`,
					);
					setTimeout(() => {
						this.connectWebSocket(node, userId, clientName).catch((error) =>
							this.debug(`WebSocket reconnection failed for ${node.identifier}`, error),
						);
					}, 5000 * node.wsReconnectAttempts);
				}
			});

			ws.on("error", (error: Error) => {
				this.debug(`WebSocket error for ${node.identifier}`, error);
				node.wsConnected = false;
				reject(error);
			});

			// Resolve after ready event is received
			const originalHandleMessage = this.handleWebSocketMessage.bind(this);
			this.handleWebSocketMessage = (node: InternalNode, message: LavalinkWebSocketMessage) => {
				if (message.op === "ready") {
					resolve();
				}
				originalHandleMessage(node, message);
			};
		});
	}

	private handleWebSocketMessage(node: InternalNode, message: LavalinkWebSocketMessage): void {
		switch (message.op) {
			case "ready": {
				const readyMsg = message as LavalinkReadyMessage;
				node.sessionId = readyMsg.sessionId;
				this.debug(`Node ${node.identifier} session ready: ${readyMsg.sessionId} (resumed: ${readyMsg.resumed})`);
				break;
			}
			case "stats": {
				const statsMsg = message as LavalinkStatsMessage;
				node.stats = {
					players: statsMsg.players,
					playingPlayers: statsMsg.playingPlayers,
					uptime: statsMsg.uptime,
					memory: statsMsg.memory,
					cpu: statsMsg.cpu,
					frameStats: statsMsg.frameStats,
				};
				this.debug(`Node ${node.identifier} stats updated`, node.stats);
				break;
			}
			case "playerUpdate": {
				const playerUpdateMsg = message as LavalinkPlayerUpdateMessage;
				this.handlePlayerUpdate(node, playerUpdateMsg);
				break;
			}
			case "event": {
				const eventMsg = message as LavalinkEventMessage;
				this.handleLavalinkEvent(node, eventMsg);
				break;
			}
			default:
				this.debug(`Unknown WebSocket message type: ${message.op}`);
		}
	}

	private handlePlayerUpdate(node: InternalNode, message: LavalinkPlayerUpdateMessage): void {
		this.debug(`Player update for guild ${message.guildId} on node ${node.identifier}`);
		this.emit("playerUpdate", node, message);
	}

	private handleLavalinkEvent(node: InternalNode, message: LavalinkEventMessage): void {
		this.debug(`Lavalink event ${message.type} for guild ${message.guildId} on node ${node.identifier}`);
		this.emit("event", node, message);
		this.emit(message.type, node, message);
	}

	closeWebSocket(node: InternalNode): void {
		if (node.ws) {
			// Close with a different code to indicate graceful shutdown
			node.ws.close(1001, "Extension destroyed");
			node.ws = undefined;
			node.wsConnected = false;
		}
	}

	closeAllWebSockets(nodes: InternalNode[]): void {
		for (const node of nodes) {
			this.closeWebSocket(node);
		}
	}

	// Event callback system
	on(event: string, callback: (node: InternalNode, data: any) => void): void {
		if (!this.eventCallbacks.has(event)) {
			this.eventCallbacks.set(event, []);
		}
		this.eventCallbacks.get(event)!.push(callback);
	}

	off(event: string, callback: (node: InternalNode, data: any) => void): void {
		const callbacks = this.eventCallbacks.get(event);
		if (callbacks) {
			const index = callbacks.indexOf(callback);
			if (index > -1) {
				callbacks.splice(index, 1);
			}
		}
	}

	private emit(event: string, node: InternalNode, data: any): void {
		const callbacks = this.eventCallbacks.get(event);
		if (callbacks) {
			for (const callback of callbacks) {
				try {
					callback(node, data);
				} catch (error) {
					this.debug(`Error in event callback for ${event}`, error);
				}
			}
		}
	}
}

/**
 * Manages player states and voice connection handling for Lavalink players.
 *
 * This class handles:
 * - Player state tracking and synchronization
 * - Voice connection state management
 * - Voice server and state update handling
 * - Player-to-node mapping and assignment
 * - Voice connection timeout and error handling
 *
 * @example
 * ```typescript
 * const stateManager = new PlayerStateManager(true); // debug enabled
 *
 * // Attach a player
 * stateManager.attachPlayer(player);
 *
 * // Handle voice updates
 * stateManager.handleVoiceServerUpdate(guildId, voiceServerData);
 * stateManager.handleVoiceStateUpdate(guildId, voiceStateData, userId);
 *
 * // Wait for voice connection
 * await stateManager.waitForVoice(player, 15000);
 * ```
 *
 * @since 1.0.0
 */
export class PlayerStateManager {
	private playerStates = new WeakMap<Player, LavalinkPlayerState>();
	private guildMap = new Map<string, Player>();
	private voiceWaiters = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
	private debug: (message: string, ...optional: any[]) => void;

	/**
	 * Creates a new PlayerStateManager instance.
	 *
	 * @param debug - Whether to enable debug logging
	 *
	 * @example
	 * ```typescript
	 * const stateManager = new PlayerStateManager(true);
	 * ```
	 */
	constructor(debug: boolean) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!debug) return;
			const formatted = `[PlayerStateManager] ${message}`;
			console.log(formatted, ...optional);
		};
	}

	/**
	 * Attaches a player to the state manager.
	 *
	 * This method initializes the player state and sets up tracking:
	 * - Creates a new state object for the player
	 * - Maps the guild ID to the player for quick lookup
	 * - Initializes default state values
	 *
	 * @param player - The player instance to attach
	 *
	 * @example
	 * ```typescript
	 * stateManager.attachPlayer(player);
	 * ```
	 */
	attachPlayer(player: Player): void {
		if (!player) return;
		this.guildMap.set(player.guildId, player);

		if (!this.playerStates.has(player)) {
			this.playerStates.set(player, {
				playing: false,
				paused: false,
				volume: player.volume ?? 100,
				skipNext: false,
				awaitingNode: false,
				awaitingTrack: false,
				voiceTimeout: null,
				lastPosition: 0,
				autoPlayChecked: false,
				voiceUpdateSent: false,
			});
		}
	}

	/**
	 * Detaches a player from the state manager.
	 *
	 * This method cleans up the player state and removes tracking:
	 * - Removes the player from the guild mapping
	 * - Cleans up voice waiters for the guild
	 * - Removes the player state from tracking
	 * - Removes the player from the assigned node
	 *
	 * @param player - The player instance to detach
	 *
	 * @example
	 * ```typescript
	 * stateManager.detachPlayer(player);
	 * ```
	 */
	detachPlayer(player: Player): void {
		const state = this.playerStates.get(player);
		if (state?.node) {
			state.node.players.delete(player.guildId);
		}
		if (player.guildId) {
			this.voiceWaiters.get(player.guildId)?.reject(new Error("Player detached"));
			this.voiceWaiters.delete(player.guildId);
		}
		this.playerStates.delete(player);
		this.guildMap.delete(player.guildId);
	}

	getState(player: Player): LavalinkPlayerState | undefined {
		return this.playerStates.get(player);
	}

	setState(player: Player, state: Partial<LavalinkPlayerState>): void {
		const currentState = this.playerStates.get(player);
		if (currentState) {
			Object.assign(currentState, state);
		}
	}

	getPlayerByGuildId(guildId: string): Player | undefined {
		return this.guildMap.get(guildId);
	}

	/**
	 * Handles voice server update events from Discord.
	 *
	 * This method processes voice server updates that contain:
	 * - Voice server token for authentication
	 * - Voice server endpoint for connection
	 * - Guild ID for identification
	 *
	 * @param guildId - Discord guild ID
	 * @param data - Voice server update data from Discord
	 *
	 * @example
	 * ```typescript
	 * stateManager.handleVoiceServerUpdate("123456789", {
	 *   token: "voice_token",
	 *   endpoint: "voice.example.com",
	 *   guild_id: "123456789"
	 * });
	 * ```
	 */
	handleVoiceServerUpdate(guildId: string, data: any): void {
		const player = this.guildMap.get(guildId);
		if (!player) return;

		const state = this.playerStates.get(player);
		if (!state) return;

		const token: string | undefined = data?.token;
		if (!token) return;
		const endpoint: string | null = typeof data?.endpoint === "string" ? data.endpoint : null;
		const resolvedGuildId = String(data?.guild_id ?? data?.guildId ?? guildId);
		const rawEvent: VoiceServerRawEvent = {
			...(typeof data === "object" && data !== null ? data : {}),
			token,
			endpoint,
			guild_id: resolvedGuildId,
		};
		if ("guildId" in rawEvent) {
			delete rawEvent.guildId;
		}
		state.voiceServer = {
			token,
			endpoint,
			guildId: resolvedGuildId,
			rawEvent,
		};

		this.debug(`VOICE_SERVER_UPDATE for guild ${guildId}`);
	}

	/**
	 * Handles voice state update events from Discord.
	 *
	 * This method processes voice state updates that contain:
	 * - Session ID for voice connection
	 * - Channel ID for voice channel
	 * - User ID for verification
	 *
	 * @param guildId - Discord guild ID
	 * @param data - Voice state update data from Discord
	 * @param userId - Discord user ID to verify against
	 *
	 * @example
	 * ```typescript
	 * stateManager.handleVoiceStateUpdate("123456789", {
	 *   session_id: "session_123",
	 *   channel_id: "456789012",
	 *   user_id: "789012345"
	 * }, "789012345");
	 * ```
	 */
	handleVoiceStateUpdate(guildId: string, data: any, userId: string): void {
		const player = this.guildMap.get(guildId);
		if (!player) return;

		const state = this.playerStates.get(player);
		if (!state) return;

		const userIdFromData = data?.user_id ?? data?.userId;
		if (userId && userIdFromData !== userId) return;

		state.voiceState = {
			sessionId: data?.session_id ?? null,
			channelId: data?.channel_id ?? null,
		};
		state.channelId = data?.channel_id ?? null;
		this.debug(`VOICE_STATE_UPDATE for guild ${guildId} (channel ${state.channelId ?? "null"})`);

		if (!state.channelId) {
			state.playing = false;
			state.paused = false;
			state.track = null;
			state.awaitingTrack = false;
		}
	}

	/**
	 * Waits for voice connection to be established for a player.
	 *
	 * This method waits until both voice server and voice state updates
	 * have been received, indicating the voice connection is ready.
	 *
	 * @param player - The player to wait for voice connection
	 * @param timeoutMs - Timeout in milliseconds (default: 15000)
	 * @returns Promise that resolves when voice is ready or rejects on timeout
	 *
	 * @example
	 * ```typescript
	 * try {
	 *   await stateManager.waitForVoice(player, 10000);
	 *   console.log("Voice connection ready!");
	 * } catch (error) {
	 *   console.log("Voice connection timed out");
	 * }
	 * ```
	 */
	waitForVoice(player: Player, timeoutMs: number = 15000): Promise<void> {
		const state = this.playerStates.get(player);
		if (!state) return Promise.resolve();
		if (state.voiceState?.sessionId && state.voiceServer?.token && state.voiceServer?.endpoint) {
			return Promise.resolve();
		}

		const guildId = player.guildId;
		if (this.voiceWaiters.has(guildId)) {
			return new Promise((resolve, reject) => {
				const existing = this.voiceWaiters.get(guildId)!;
				const originalResolve = existing.resolve;
				const originalReject = existing.reject;
				existing.resolve = () => {
					originalResolve();
					resolve();
				};
				existing.reject = (error: Error) => {
					originalReject(error);
					reject(error);
				};
			});
		}

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.voiceWaiters.delete(guildId);
				reject(new Error("Voice connection timed out"));
			}, timeoutMs);
			this.voiceWaiters.set(guildId, {
				resolve: () => {
					clearTimeout(timer);
					this.voiceWaiters.delete(guildId);
					resolve();
				},
				reject: (error: Error) => {
					clearTimeout(timer);
					this.voiceWaiters.delete(guildId);
					reject(error);
				},
				timer,
			});
		});
	}

	resolveVoiceWaiter(guildId: string): void {
		this.voiceWaiters.get(guildId)?.resolve();
		this.voiceWaiters.delete(guildId);
	}

	rejectVoiceWaiter(guildId: string, error: Error): void {
		this.voiceWaiters.get(guildId)?.reject(error);
		this.voiceWaiters.delete(guildId);
	}

	getAllPlayers(): Player[] {
		return Array.from(this.guildMap.values());
	}

	getAllStates(): Map<Player, LavalinkPlayerState> {
		const states = new Map<Player, LavalinkPlayerState>();
		for (const player of this.guildMap.values()) {
			const state = this.playerStates.get(player);
			if (state) {
				states.set(player, state);
			}
		}
		return states;
	}

	updatePlayerPosition(player: Player, position: number): void {
		const state = this.playerStates.get(player);
		if (state) {
			state.lastPosition = position;
		}
	}

	setPlayerNode(player: Player, node: InternalNode): void {
		const state = this.playerStates.get(player);
		if (state) {
			// Reset voice update sent flag when node changes
			state.voiceUpdateSent = false;
			state.node = node;
			node.players.add(player.guildId);
		}
	}

	clearPlayerNode(player: Player): void {
		const state = this.playerStates.get(player);
		if (state?.node) {
			state.node.players.delete(player.guildId);
			state.node = undefined;
		}
	}

	destroy(): void {
		// Clear all voice waiters
		for (const [guildId, waiter] of this.voiceWaiters) {
			clearTimeout(waiter.timer);
			waiter.reject(new Error("PlayerStateManager destroyed"));
		}
		this.voiceWaiters.clear();
		this.playerStates = new WeakMap();
		this.guildMap.clear();
	}
}

/**
 * Manages Lavalink node connections and operations.
 *
 * This class handles:
 * - Connection management to multiple Lavalink nodes
 * - Load balancing and node selection strategies
 * - REST API operations for track loading and player management
 * - WebSocket event handling for real-time updates
 * - Automatic failover and reconnection
 *
 * @example
 * ```typescript
 * const nodeManager = new NodeManager({
 *   nodes: [
 *     { host: "localhost", port: 2333, password: "youshallnotpass" },
 *     { host: "backup.example.com", port: 443, password: "backup", secure: true }
 *   ],
 *   debug: true
 * });
 *
 * // Initialize connections
 * await nodeManager.initializeConnections("botUserId", "MyBot");
 *
 * // Select best node
 * const node = nodeManager.selectNode("players");
 * ```
 *
 * @since 1.0.0
 */
export class NodeManager {
	private nodes: InternalNode[] = [];
	private wsHandler: WebSocketHandler;
	private debug: (message: string, ...optional: any[]) => void;

	/**
	 * Creates a new NodeManager instance.
	 *
	 * @param options - Lavalink extension options containing node configurations
	 * @param options.nodes - Array of Lavalink node configurations
	 * @param options.debug - Enable debug logging (optional)
	 * @param options.clientName - Client name for identification (optional)
	 * @param options.requestTimeoutMs - Request timeout in milliseconds (optional)
	 *
	 * @example
	 * ```typescript
	 * const nodeManager = new NodeManager({
	 *   nodes: [
	 *     { host: "localhost", port: 2333, password: "youshallnotpass" }
	 *   ],
	 *   debug: true,
	 *   clientName: "MyBot",
	 *   requestTimeoutMs: 10000
	 * });
	 * ```
	 */
	constructor(options: LavalinkExtOptions) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!options.debug) return;
			const formatted = `[NodeManager] ${message}`;
			console.log(formatted, ...optional);
		};
		this.wsHandler = new WebSocketHandler(options.debug ?? false);
		this.initializeNodes(options);
	}

	private initializeNodes(options: LavalinkExtOptions): void {
		for (const config of options.nodes) {
			this.nodes.push(this.createNode(config, options));
		}
	}

	private createNode(config: LavalinkNodeOptions, options: LavalinkExtOptions): InternalNode {
		const secure = config.secure ?? true;
		const port = config.port ?? (secure ? 443 : 2333);
		const identifier = config.identifier ?? `${config.host}:${port}`;
		const protocol = secure ? "https" : "http";
		const baseURL = `${protocol}://${config.host}:${port}`;
		const headers: Record<string, string> = {
			Authorization: config.password,
			"Client-Name": options.clientName ?? `ziplayer-extension/3.0.0`,
			// "User-Agent": "Lavalink-Client/4.0.0", // Changed from browser UA
			Accept: "application/json", // Explicitly ask for JSON
			"Content-Type": "application/json",
		};
		const rest = axios.create({
			baseURL,
			timeout: options.requestTimeoutMs ?? 10_000,
			headers,
			maxRedirects: 0, // Don't follow redirects
			validateStatus: () => true,
		});

		rest.interceptors.response.use(
			(response) => {
				// Check if response is HTML instead of JSON
				const contentType = response.headers["content-type"];
				const isHtmlResponse =
					typeof contentType === "string" ? contentType.includes("text/html")
					: Array.isArray(contentType) ? contentType.some((value) => value.includes("text/html"))
					: false;
				if (isHtmlResponse) {
					throw new Error(`Lavalink node returned HTML instead of JSON. The node may be misconfigured or blocked.`);
				}
				return response;
			},
			(error) => Promise.reject(error),
		);

		return {
			...config,
			identifier,
			port,
			secure,
			rest,
			connected: false,
			wsConnected: false,
			lastPing: undefined,
			players: new Set<string>(),
			wsReconnectAttempts: 0,
			maxReconnectAttempts: 5,
		};
	}

	/**
	 * Initializes connections to all configured Lavalink nodes.
	 *
	 * This method tests connections to all nodes and establishes WebSocket
	 * connections for real-time event handling. It runs in parallel for
	 * all nodes to minimize initialization time.
	 *
	 * @param userId - Discord user ID of the bot
	 * @param clientName - Name to identify this client to Lavalink nodes
	 *
	 * @example
	 * ```typescript
	 * await nodeManager.initializeConnections("123456789012345678", "MyMusicBot");
	 * ```
	 */
	async initializeConnections(userId: string, clientName: string): Promise<void> {
		this.debug("Initializing node connections");

		await Promise.all(
			this.nodes.map((node) =>
				this.testNodeConnection(node, userId, clientName).catch((error) =>
					this.debug(`Failed to test node ${node.identifier}`, error),
				),
			),
		);
	}

	private async testNodeConnection(node: InternalNode, userId: string, clientName: string): Promise<void> {
		try {
			const response = await node.rest.get("/version");
			node.connected = true;
			this.debug(`Node ${node.identifier} connected successfully`);
			// Connect WebSocket to get sessionId
			await this.wsHandler.connectWebSocket(node, userId, clientName);
		} catch (error) {
			node.connected = false;
			this.debug(`Node ${node.identifier} connection failed`, error);
		}
	}

	/**
	 * Selects the best available node based on the specified strategy.
	 *
	 * This method chooses the optimal node for new players based on:
	 * - Current player count (default strategy)
	 * - CPU usage (lowest first)
	 * - Memory usage (lowest first)
	 * - Random selection
	 *
	 * @param nodeSort - Node selection strategy (default: "players")
	 * @returns The best available node, or null if no nodes are connected
	 *
	 * @example
	 * ```typescript
	 * // Select node with fewest players
	 * const node = nodeManager.selectNode("players");
	 *
	 * // Select node with lowest CPU usage
	 * const cpuNode = nodeManager.selectNode("cpu");
	 *
	 * // Select random available node
	 * const randomNode = nodeManager.selectNode("random");
	 * ```
	 */
	selectNode(nodeSort: "players" | "cpu" | "memory" | "random" = "players"): InternalNode | null {
		const connected = this.nodes.filter((node) => node.connected && node.wsConnected && node.sessionId);
		if (connected.length === 0) return null;

		switch (nodeSort) {
			case "cpu":
				connected.sort((a, b) => {
					const aLoad = a.stats?.cpu?.systemLoad ?? Number.POSITIVE_INFINITY;
					const bLoad = b.stats?.cpu?.systemLoad ?? Number.POSITIVE_INFINITY;
					return aLoad - bLoad;
				});
				break;
			case "memory":
				connected.sort((a, b) => {
					const aMem = a.stats?.memory?.used ?? Number.POSITIVE_INFINITY;
					const bMem = b.stats?.memory?.used ?? Number.POSITIVE_INFINITY;
					return aMem - bMem;
				});
				break;
			case "random":
				return connected[Math.floor(Math.random() * connected.length)];
			case "players":
			default:
				connected.sort((a, b) => a.players.size - b.players.size);
		}
		return connected[0] ?? null;
	}

	getNode(identifier: string): InternalNode | undefined {
		return this.nodes.find((node) => node.identifier === identifier);
	}

	getAllNodes(): InternalNode[] {
		return [...this.nodes];
	}

	/**
	 * Loads tracks from a Lavalink node using the specified identifier.
	 *
	 * This method queries a Lavalink node for tracks using various identifiers:
	 * - Direct URLs (YouTube, SoundCloud, etc.)
	 * - Search queries with prefixes (e.g., "ytsearch:", "scsearch:")
	 * - Track identifiers
	 *
	 * @param node - The Lavalink node to query
	 * @param identifier - Track identifier or search query
	 * @returns Track loading result from Lavalink
	 * @throws {Error} If the request fails
	 *
	 * @example
	 * ```typescript
	 * const result = await nodeManager.loadTracks(node, "ytsearch:Never Gonna Give You Up");
	 * console.log(`Found ${result.tracks.length} tracks`);
	 * ```
	 */
	async loadTracks(node: InternalNode, identifier: string): Promise<any> {
		this.debug(`Loading tracks from node ${node.identifier} identifier=${identifier}`);
		const res = await node.rest.get(`/v4/loadtracks`, { params: { identifier } }).catch((error: any) => {
			this.debug(`loadTracks request failed for ${node.identifier} id=${identifier}`, error);
			throw error;
		});
		this.debug(`loadTracks response for ${node.identifier} id=${identifier} loadType=${res.data?.loadType}`);
		return res.data;
	}

	/**
	 * Updates a player on a Lavalink node.
	 *
	 * This method sends player updates to Lavalink including:
	 * - Track changes
	 * - Volume adjustments
	 * - Pause/resume states
	 * - Position updates
	 *
	 * @param node - The Lavalink node to update the player on
	 * @param guildId - Discord guild ID of the player
	 * @param payload - Player update payload
	 *
	 * @example
	 * ```typescript
	 * await nodeManager.updatePlayer(node, "123456789", {
	 *   track: { encoded: "trackData" },
	 *   volume: 50,
	 *   paused: false
	 * });
	 * ```
	 */
	async updatePlayer(node: InternalNode, guildId: string, payload: Record<string, any>): Promise<void> {
		try {
			const payl = await node.rest.patch(`/v4/sessions/${node.sessionId}/players/${guildId}`, payload);
		} catch (error: any) {
			// Don't throw if the connection is already closed, player doesn't exist, or bad request
			if (
				error.response?.status === 404 ||
				error.response?.status === 400 ||
				error.code === "ECONNRESET" ||
				error.code === "ECONNREFUSED"
			) {
				this.debug(`Player ${guildId} not found, bad request, or connection closed, skipping update`);
				return;
			}
			throw error;
		}
	}

	async destroyPlayer(node: InternalNode, guildId: string): Promise<void> {
		try {
			await node.rest.delete(`/v4/sessions/${node.sessionId}/players/${guildId}`);
		} catch (error: any) {
			// Don't log as error if the player doesn't exist or connection is closed
			if (error.response?.status === 404 || error.code === "ECONNRESET" || error.code === "ECONNREFUSED") {
				this.debug(`Player ${guildId} already destroyed or connection closed`);
			} else {
				this.debug(`Failed to destroy Lavalink player for ${guildId}`, error);
			}
		} finally {
			node.players.delete(guildId);
		}
	}

	async getPlayerInfo(node: InternalNode, guildId: string): Promise<any> {
		const response = await node.rest.get(`/v4/sessions/${node.sessionId}/players/${guildId}`);
		return response.data;
	}

	closeAllConnections(): void {
		this.wsHandler.closeAllWebSockets(this.nodes);
	}

	// Expose WebSocket event handling
	onWebSocketEvent(event: string, callback: (node: InternalNode, data: any) => void): void {
		this.wsHandler.on(event, callback);
	}

	offWebSocketEvent(event: string, callback: (node: InternalNode, data: any) => void): void {
		this.wsHandler.off(event, callback);
	}

	destroy(): void {
		this.closeAllConnections();
		this.nodes = [];
	}
}

export class TrackResolver {
	private debug: (message: string, ...optional: any[]) => void;

	constructor(debug: boolean) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!debug) return;
			const formatted = `[TrackResolver] ${message}`;
			console.log(formatted, ...optional);
		};
	}

	mapToTrack(raw: LavalinkRawTrack, requestedBy: Requester, nodeIdentifier?: string | null): Track {
		const track: Track = {
			id: raw.info.identifier,
			title: raw.info.title,
			url: raw.info.uri ?? raw.info.identifier,
			duration: raw.info.length ?? 0,
			thumbnail: raw.info.artworkUrl ?? undefined,
			requestedBy,
			source: raw.info.sourceName ?? "lavalink",
			metadata: {
				lavalink: {
					encoded: raw.encoded,
					info: raw.info,
					pluginInfo: raw.pluginInfo ?? {},
					node: nodeIdentifier ?? null,
				},
			},
		};
		return track;
	}

	resolveTrackFromLavalink(player: Player, raw: LavalinkRawTrack): Track | null {
		if (!raw) return null;
		const current = player.queue.currentTrack;
		if (current && getEncoded(current) === raw.encoded) return current;
		const upcoming = player.queue.tracks;
		for (const track of [current, ...upcoming]) {
			if (track && getEncoded(track) === raw.encoded) return track;
		}
		return {
			id: raw.info.identifier,
			title: raw.info.title,
			url: raw.info.uri ?? raw.info.identifier,
			duration: raw.info.length ?? 0,
			thumbnail: raw.info.artworkUrl ?? undefined,
			requestedBy: current?.requestedBy ?? { id: "Unknown", username: "Unknown" },
			source: raw.info.sourceName ?? "lavalink",
			metadata: {
				...(current?.metadata ?? {}),
				lavalink: {
					encoded: raw.encoded,
					info: raw.info,
					pluginInfo: raw.pluginInfo,
					node: current?.metadata?.lavalink?.node ?? null,
				},
			},
		};
	}

	private getCandidateNodes(nodeManager: any): InternalNode[] {
		const primary = nodeManager.selectNode() as InternalNode | null;
		const all = (typeof nodeManager.getAllNodes === "function" ? nodeManager.getAllNodes() : []) as InternalNode[];
		const connected = all.filter((n) => n.connected && n.wsConnected && n.sessionId);
		if (!primary) return connected;
		return [primary, ...connected.filter((n) => n !== primary)];
	}

	private async loadTracksWithFallback(nodeManager: any, identifier: string): Promise<{ node: InternalNode; response: any }> {
		const candidates = this.getCandidateNodes(nodeManager);
		if (candidates.length === 0) throw new Error("No Lavalink nodes connected");

		let lastError: Error | null = null;
		for (const node of candidates) {
			try {
				const response = await nodeManager.loadTracks(node, identifier);
				if (!response) {
					lastError = new Error("Invalid response from Lavalink");
					continue;
				}
				if (response.loadType === "error") {
					const data = response.data as { message?: string; severity?: string } | null;
					lastError = new Error(data?.message ?? "Lavalink error");
					continue;
				}
				return { node, response };
			} catch (err) {
				lastError = err instanceof Error ? err : new Error(String(err));
			}
		}
		throw lastError ?? new Error("All Lavalink nodes failed to load tracks");
	}

	async ensureTrackEncoded(player: any, track: Track, requestedBy: Requester, nodeManager: any): Promise<void> {
		if (getEncoded(track)) return;

		const identifier = track.url && isUrl(track.url) ? track.url : track.id || track.title;
		if (!identifier) throw new Error("Cannot resolve track identifier for Lavalink");

		this.debug(`Ensuring track encoded with identifier: ${identifier} (isUrl: ${isUrl(identifier)})`);

		const { node, response } = await this.loadTracksWithFallback(nodeManager, identifier);

		if (response.loadType === "empty") {
			throw new Error("Track not found on Lavalink");
		}

		let raw: LavalinkRawTrack | null = null;

		if (response.loadType === "track") {
			// For 'track' type, data is a single object
			raw = response.data as LavalinkRawTrack;
		} else if (response.loadType === "search" || response.loadType === "playlist") {
			// For 'search' or 'playlist' type, get first track from array
			const tracks =
				Array.isArray(response.data) ?
					(response.data as LavalinkRawTrack[])
				:	((response.data as LavalinkPlaylistData)?.tracks ?? []);
			raw = tracks[0];
		}

		if (!raw) throw new Error("Track not found on Lavalink");

		const mapped = this.mapToTrack(raw, requestedBy, node.identifier);
		track.metadata = mapped.metadata;
	}

	async searchLavalink(
		query: string,
		requestedBy: Requester,
		nodeManager: any,
		searchPrefix: string = "ytsearch",
	): Promise<SearchResult> {
		const hasPrefix = /^[a-z]{2,10}search:/i.test(query);
		const identifier = isUrl(query) || hasPrefix ? query : `${searchPrefix}:${query}`;
		this.debug(`Searching with identifier: ${identifier} (isUrl: ${isUrl(query)})`);

		const { node, response } = await this.loadTracksWithFallback(nodeManager, identifier);

		switch (response.loadType) {
			case "error": {
				const data = response.data as { message?: string; severity?: string } | null;
				throw new Error(data?.message ?? "Lavalink error");
			}
			case "empty":
				throw new Error("No tracks found");
			case "playlist": {
				const playlist = response.data as LavalinkPlaylistData;
				const tracks = playlist.tracks.map((raw) => this.mapToTrack(raw, requestedBy, node.identifier));
				return {
					tracks,
					playlist: {
						name: playlist.info?.name ?? "Playlist",
						url: playlist.info?.url ?? identifier,
						thumbnail: playlist.info?.artworkUrl ?? undefined,
					},
				};
			}
			case "track": {
				const raw = response.data as LavalinkRawTrack;
				if (!raw) throw new Error("No track data received");
				return { tracks: [this.mapToTrack(raw, requestedBy, node.identifier)] };
			}
			case "search":
			default: {
				const list = Array.isArray(response.data) ? (response.data as LavalinkRawTrack[]) : [];
				const tracks = list.map((raw) => this.mapToTrack(raw, requestedBy, node.identifier));
				return { tracks };
			}
		}
	}
}

export class VoiceHandler {
	private debug: (message: string, ...optional: any[]) => void;

	constructor(debug: boolean) {
		this.debug = (message: string, ...optional: any[]) => {
			if (!debug) return;
			const formatted = `[VoiceHandler] ${message}`;
			console.log(formatted, ...optional);
		};
	}

	async sendVoiceUpdate(node: InternalNode, guildId: string, state: LavalinkPlayerState): Promise<void> {
		if (!state.voiceState?.sessionId || !state.voiceServer) return;

		const payload = {
			voice: {
				token: state.voiceServer.token,
				endpoint: state.voiceServer.endpoint,
				sessionId: state.voiceState.sessionId,
			},
		};
		await node.rest.patch(`/v4/sessions/${node.sessionId}/players/${guildId}`, payload);
	}

	handleRawEvent(packet: any, userId: string, playerStateManager: any, nodeManager: any): void {
		if (!packet || typeof packet !== "object") return;
		const t = packet.t as string | undefined;
		if (!t || (t !== "VOICE_STATE_UPDATE" && t !== "VOICE_SERVER_UPDATE")) return;

		const data: any = packet.d;
		const guildId: string | undefined = data?.guild_id ?? data?.guildId;
		if (!guildId) return;

		const player = playerStateManager.getPlayerByGuildId(guildId);
		if (!player) return;

		const state = playerStateManager.getState(player);
		if (!state) return;

		// Store previous voice state to check if update is needed
		const prevVoiceState = { ...state.voiceState };
		const prevVoiceServer = { ...state.voiceServer };
		if (t === "VOICE_SERVER_UPDATE") {
			playerStateManager.handleVoiceServerUpdate(guildId, data);
		} else if (t === "VOICE_STATE_UPDATE") {
			playerStateManager.handleVoiceStateUpdate(guildId, data, userId);
			if (!state.channelId) {
				state.voiceUpdateSent = false;
				state.voiceServer = undefined;
			}
		}

		// Only send voice update if voice state actually changed and we have a node assigned
		const voiceStateChanged =
			prevVoiceState?.sessionId !== state.voiceState?.sessionId ||
			prevVoiceServer?.token !== state.voiceServer?.token ||
			prevVoiceServer?.endpoint !== state.voiceServer?.endpoint;

		if (voiceStateChanged && state.voiceState?.sessionId && state.voiceServer?.token && state.voiceServer?.endpoint) {
			playerStateManager.resolveVoiceWaiter(guildId);
			if (state.node) {
				// Only send to the assigned node, not all nodes
				this.sendVoiceUpdate(state.node, guildId, state).catch((error) =>
					this.debug(`Failed to send voiceUpdate for ${guildId} to ${state.node.identifier}`, error),
				);
				// Mark voice update as sent
				state.voiceUpdateSent = true;
			}
		}
	}
}

export const isTrack = (value: any): value is Track => value && typeof value === "object" && typeof value.title === "string";

export const isUrl = (value: string): boolean => {
	if (!/^(https?:\/\/|wss?:\/\/)/i.test(value)) return false;
	try {
		new URL(value);
		return true;
	} catch {
		return false;
	}
};

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const getEncoded = (track: Track | null | undefined): string | null => {
	if (!track) return null;
	const encoded = (track as any)?.metadata?.lavalink?.encoded;
	return typeof encoded === "string" ? encoded : null;
};

export const createDebugLogger = (debug: boolean, prefix: string) => {
	return (message: string, ...optional: any[]) => {
		if (!debug) return;
		const formatted = `[${prefix}] ${message}`;
		console.log(formatted, ...optional);
	};
};

//#region Main
export class lavalinkExt extends BaseExtension {
	name = "lavalinkExt";
	version = "1.0.0";
	/** Player given to the constructor (legacy form); attached once on `active()`. Not kept afterwards. */
	private pendingPlayer: Player | null = null;

	// Core managers
	private nodeManager: NodeManager;
	private playerStateManager: PlayerStateManager;
	private trackResolver: TrackResolver;
	private voiceHandler: VoiceHandler;

	// Legacy properties for compatibility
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

		// Initialize debug logger
		// Legacy `options.debug: boolean` now just picks the default PRIORITY for this
		// extension's messages; actual visibility is still governed by the player's
		// central debugLevel via the inherited debugLog().
		this.lavalinkDebug = (message: string, ...optional: any[]) =>
			this.debugLog(this.options.debug ? "debug" : "verbose", message, ...optional);

		// Initialize managers
		this.nodeManager = new NodeManager(this.options);
		this.playerStateManager = new PlayerStateManager(this.options.debug ?? false);
		this.trackResolver = new TrackResolver(this.options.debug ?? false);
		this.voiceHandler = new VoiceHandler(this.options.debug ?? false);

		// Setup WebSocket event handlers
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
		// Handle player updates from WebSocket instead of polling
		this.nodeManager.onWebSocketEvent("playerUpdate", (node, message) => {
			this.handleWebSocketPlayerUpdate(node, message);
		});

		// Handle Lavalink events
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
		// Increase interval since WebSocket handles most updates in real-time
		const interval = this.options.updateInterval ?? 30_000; // 30 seconds instead of 5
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

	// WebSocket event handlers
	private handleWebSocketPlayerUpdate(node: any, message: any): void {
		const player = this.playerStateManager.getPlayerByGuildId(message.guildId);
		if (!player) return;

		const state = this.playerStateManager.getState(player);
		if (!state || state.node !== node) return;

		// Update position from WebSocket data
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
			// playRemote() in Player already emitted trackStart — do NOT re-emit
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

		// With WebSocket events handling most updates, we only need to do minimal REST polling
		// This is now mainly for cleanup and fallback scenarios
		try {
			// Only check if player exists on Lavalink (lightweight check)
			const playerInfo = await this.nodeManager.getPlayerInfo(node, player.guildId);

			if (!playerInfo) {
				// Player doesn't exist on Lavalink, clean up
				state.playing = false;
				state.paused = false;
				state.track = null;

				return;
			}

			// Only update pause state if it differs (WebSocket doesn't always send pause updates)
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

			// Update volume if it changed
			if (playerInfo.volume !== undefined && playerInfo.volume !== state.volume) {
				state.volume = playerInfo.volume;
				player.setVolume(playerInfo.volume);
			}
		} catch (error) {
			// Player might not exist on this node, try to find another node
			if (error instanceof Error && error.message.includes("404")) {
				state.node.players.delete(player.guildId);
				state.node = undefined;
			}
			// throw error;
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
		// Signal Player to leave REMOTE mode and restore preload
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
			return null; // no Lavalink nodes — fall through to normal plugins
		}

		// Ensure track carries Lavalink encoded payload
		try {
			await this.trackResolver.ensureTrackEncoded(player, track, track.requestedBy ?? "Unknown", this.nodeManager);
		} catch (err) {
			this.lavalinkDebug(`provideStream: encode failed for ${track.title}: ${(err as Error).message}`);
			return null;
		}

		const encoded = getEncoded(track);
		if (!encoded) return null;

		// Capture node ref in closure (node may be reassigned later)
		const boundNode = node;
		const initialPosition =
			typeof (payload as any)?.position === "number" && (payload as any).position > 0 ?
				Math.floor((payload as any).position)
			:	undefined;

		// ── Build the remote handle ────────────────────────────────────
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
