import { EventEmitter } from "node:events";
import { Bus } from "../bus";
import { createControllers, type ControllerSet } from "../controllers";
import { FlowRegistry, registerDefaultFlows } from "../flows";
import {
	normalizeTrackMiddleware,
	type PlayerManagerOptions,
	type PlayerManagerStats,
	type PlayerOptions,
	type PlayOptions,
	type SearchOptions,
	type SearchResult,
	type SourcePluginLike,
	type StreamInfo,
	type Track,
	type Requester,
	type VoiceChannel,
} from "../types";
import { attachEventBridge } from "./EventBridge";
import { assertVoiceChannel, Player, type PlayerHost } from "./Player";
import { PLAYER_DEFAULTS } from "../utils/constants";

const GLOBAL_MANAGER_KEY = Symbol.for("ziplayer.globalManager");

type GlobalWithManager = typeof globalThis & {
	[GLOBAL_MANAGER_KEY]?: PlayerManager | null;
};

export function getGlobalManager(): PlayerManager | null {
	return (globalThis as GlobalWithManager)[GLOBAL_MANAGER_KEY] ?? null;
}

function resolveGuildId(guildOrId: string | { id: string } | { guildId: string }): string {
	if (typeof guildOrId === "string" && guildOrId === "*") throw new TypeError("Invalid guild or player identifier: *");
	if (typeof guildOrId === "string") return guildOrId;
	if (guildOrId && typeof guildOrId === "object") {
		if (typeof (guildOrId as any).guildId === "string") return (guildOrId as any).guildId;
		if (typeof (guildOrId as any).guild?.id === "string") return (guildOrId as any).guild.id;
		if (typeof (guildOrId as any).id === "string") return (guildOrId as any).id;
	}
	throw new TypeError("Invalid guild or player identifier");
}

/**
 * Coordinates `Bus`, `FlowRegistry`, `ControllerSet`, and `Player` instances.
 */
export class PlayerManager extends EventEmitter implements PlayerHost {
	public readonly bus: Bus;
	public readonly flows: FlowRegistry;
	public readonly controllers: ControllerSet;
	public readonly players = new Map<string, Player>();
	public readonly extensions = new Map<string, any>();
	public readonly cache = new Map<string, unknown>();
	private readonly lastActivity = new Map<string, number>();
	private readonly options: PlayerManagerOptions;
	private readonly unbridge: () => void;
	private readonly untrace: () => void;
	private cleanupTimer: ReturnType<typeof setInterval> | null = null;

	public constructor(options: PlayerManagerOptions = {}) {
		super();
		this.options = {
			extractorTimeout: PLAYER_DEFAULTS.extractorTimeout,
			autoCleanup: false,
			cleanupInterval: PLAYER_DEFAULTS.cleanupInterval,
			...options,
			debugLevel:
				options.debugLevel === true ? "debug"
				: options.debugLevel === false ? "off"
				: options.debugLevel,
		};

		this.bus = new Bus({
			defaultTimeoutMs: this.options.extractorTimeout ?? PLAYER_DEFAULTS.extractorTimeout,
			log: (level, message, meta) => {
				if (!this.shouldLog(level)) return;
				this.emit("debug", `[${level}] ${message}`, meta);
			},
		});

		this.flows = new FlowRegistry(this.bus);

		if (this.options.flows) {
			for (const [name, fn] of Object.entries(this.options.flows)) {
				this.flows.patch(name, fn);
			}
		}

		this.controllers = createControllers(this.bus);
		this.controllers.audio.playerResolver = (id) => this.players.get(id)?.handle();
		if (this.options.trackMiddleware) {
			this.controllers.resolve.setManagerMiddlewares(normalizeTrackMiddleware(this.options.trackMiddleware));
		}

		for (const plugin of this.options.plugins ?? []) {
			this.addPlugin(plugin);
		}

		for (const ext of this.options.extensions ?? []) {
			this.registerExtension(ext);
		}

		this.unbridge = attachEventBridge(this.bus, {
			getPlayer: (id) => this.players.get(id),
			emitManager: (event, ...args) => this.emit(event, ...args),
			touchActivity: (id) => this.lastActivity.set(id, Date.now()),
		});

		this.untrace = this.bus.onTrace((rec) => {
			if (!this.shouldLog("debug")) return;
			const who = rec.playerId ? ` player=${rec.playerId}` : "";
			const parent = rec.parent !== undefined ? ` parent=${rec.parent}` : "";
			const stage = rec.stage ? ` stage=${rec.stage}` : "";
			const handler = rec.handlerId ? ` handler=${rec.handlerId}` : "";
			const err = rec.error ? ` error=${rec.error}` : "";
			const ms = Math.round(rec.durationMs * 100) / 100;
			this.emit(
				"debug",
				`[bus:${rec.kind}] ${rec.name} seq=${rec.seq}${parent} status=${rec.status} ${ms}ms${who}${stage}${handler} source=${rec.source}${err}`,
			);
		});

		if (this.options.autoCleanup) {
			const interval = Math.max(1000, this.options.cleanupInterval ?? 60_000);
			this.cleanupTimer = setInterval(() => {
				const now = Date.now();
				for (const [id, player] of this.players.entries()) {
					const last = this.lastActivity.get(id) ?? now;
					if (!player.isPlaying && !player.isPaused && now - last > interval * 5) {
						void player.destroy();
					}
				}
			}, interval);
			this.cleanupTimer.unref?.();
		}

		(globalThis as GlobalWithManager)[GLOBAL_MANAGER_KEY] = this;
	}

	public get debugEnabled(): boolean {
		return (
			Boolean(this.options.debugLevel) && String(this.options.debugLevel) !== "none" && String(this.options.debugLevel) !== "off"
		);
	}

	private shouldLog(level: "debug" | "warn" | "error"): boolean {
		if (!this.debugEnabled) return false;
		const configured = String(this.options.debugLevel);
		if (configured === "error") return level === "error";
		if (configured === "warn") return level === "error" || level === "warn";
		return true;
	}

	private registerExtension(ext: any): void {
		if (!ext || typeof ext !== "object") return;
		const name = ext.name ?? `ext-${this.extensions.size + 1}`;
		this.extensions.set(name, ext);
		// lets BaseExtension.debug() write to the manager's debug channel without keeping a player
		if (typeof ext.bindBus === "function") ext.bindBus(this.bus);
		if (typeof ext.active === "function") {
			Promise.resolve(ext.active(this.bus, this)).catch((err) => {
				this.emit("debug", `[extension:${name}] active() failed: ${err instanceof Error ? err.message : String(err)}`);
			});
		}
	}

	public addPlugin(plugin: SourcePluginLike) {
		const registered = this.controllers.plugins.addPlugin(plugin);
		if (typeof (registered as any).bindManager === "function") {
			(registered as any).bindManager(this);
		}
		return registered;
	}

	public removePlugin(plugin: string | { name: string }) {
		return this.controllers.plugins.removePlugin(typeof plugin === "string" ? plugin : plugin.name);
	}

	public async create(guildOrId: string | { id: string } | { guildId: string }, options: PlayerOptions = {}): Promise<Player> {
		const id = resolveGuildId(guildOrId);
		const existing = this.players.get(id);
		if (existing && !existing.isDestroyed) return existing;

		const merged: PlayerOptions = {
			extractorTimeout: this.options.extractorTimeout,
			...options,
		};
		const player = new Player(id, merged, this);
		this.players.set(id, player);
		this.lastActivity.set(id, Date.now());

		for (const extRef of merged.extensions ?? []) {
			if (typeof extRef === "string") {
				const ext = this.extensions.get(extRef);
				if (ext) await player.attachExtension(ext);
			} else if (extRef && typeof extRef === "object") {
				if (!this.extensions.has(extRef.name)) this.registerExtension(extRef);
				await player.attachExtension(extRef);
			}
		}

		return player;
	}

	public get(guildOrId: string | { id: string } | { guildId: string }): Player | undefined {
		const id = resolveGuildId(guildOrId);
		return this.players.get(id);
	}

	public getPlayer(guildOrId: string | { id: string } | { guildId: string }): Player | undefined {
		return this.get(guildOrId);
	}
	public listPlayers(): Player[] {
		return [...this.players.values()];
	}
	public has(guildOrId: string | { id: string } | { guildId: string }): boolean {
		return this.players.has(resolveGuildId(guildOrId));
	}

	public async play(
		channel: VoiceChannel,
		query: Parameters<Player["play"]>[0],
		options?: PlayOptions & { id?: string; playerOptions?: PlayerOptions },
	): Promise<ReturnType<Player["play"]>> {
		assertVoiceChannel(channel);
		const playerId = options?.id ?? channel.guild?.id ?? (channel as any).guildId ?? channel.id;
		const player = await this.create(playerId, options?.playerOptions);
		const conn = player.connection;
		const isReady = conn && (conn.state?.status === "ready" || (conn.state as any)?.status === 0);
		const currentChannelId = (conn as any)?.joinConfig?.channelId;
		if (!isReady || (currentChannelId && currentChannelId !== channel.id)) {
			await player.connect(channel);
		}
		return player.play(query, options);
	}

	public async search(query: string, optionsOrRequestedBy?: SearchOptions | Requester): Promise<SearchResult> {
		const options: SearchOptions =
			(
				optionsOrRequestedBy &&
				typeof optionsOrRequestedBy === "object" &&
				("plugin" in optionsOrRequestedBy || "signal" in optionsOrRequestedBy || "requestedBy" in optionsOrRequestedBy)
			) ?
				(optionsOrRequestedBy as SearchOptions)
			: optionsOrRequestedBy !== undefined ? { requestedBy: optionsOrRequestedBy as Requester }
			: {};
		const res = await this.bus.value<SearchResult>(
			"search.resolve",
			{ query, requestedBy: options.requestedBy, options },
			{ mode: "first", signal: options.signal, source: "PlayerManager" },
		);
		return res ?? { tracks: [], query };
	}

	public async resolveStream(
		track: Track,
		options?: { fresh?: boolean; signal?: AbortSignal; playerId?: string },
	): Promise<StreamInfo | null> {
		const info = await this.bus.value<StreamInfo>(
			"stream.get",
			{ playerId: options?.playerId, track, usePreload: options?.fresh ? false : undefined },
			{ mode: "first", signal: options?.signal, playerId: options?.playerId, source: "PlayerManager" },
		);
		return info ?? null;
	}

	public async destroy(guildOrId?: string | { id: string } | { guildId: string }): Promise<void> {
		if (!guildOrId) {
			await this.dispose();
			return;
		}
		const id = resolveGuildId(guildOrId);
		const player = this.players.get(id);
		if (player) await player.destroy();
	}

	public changePlayerId(currentId: string | { id: string }, nextId: string | { id: string }): Player {
		const oldKey = resolveGuildId(currentId);
		const player = this.players.get(oldKey);
		if (!player) throw new Error(`Player not found: ${oldKey}`);
		player.changePlayerId(nextId);
		return player;
	}

	public onPlayerIdChange(oldId: string, newId: string, player: Player): void {
		if (this.players.has(newId)) {
			throw new Error(`Player ID "${newId}" already exists`);
		}
		this.controllers.rekeyPlayer(oldId, newId);
		this.bus.rekeyPlayer(oldId, newId);
		this.players.delete(oldId);
		this.players.set(newId, player);
		const act = this.lastActivity.get(oldId);
		this.lastActivity.delete(oldId);
		if (act !== undefined) this.lastActivity.set(newId, act);
		this.emit("playerIdChange", player, newId, oldId);
	}

	public onPlayerDestroyed(playerId: string): void {
		this.players.delete(playerId);
		this.lastActivity.delete(playerId);
	}

	public getStats(): PlayerManagerStats {
		let playing = 0;
		let paused = 0;
		let idle = 0;
		let totalTracks = 0;
		let connected = 0;
		for (const p of this.players.values()) {
			if (p.isPaused) paused++;
			else if (p.isPlaying) playing++;
			else idle++;
			totalTracks += p.queue.size;
			if (p.connection) connected++;
		}
		return {
			players: this.players.size,
			totalPlayers: this.players.size,
			playback: { playing, paused, idle },
			streams: { active: playing, loading: 0 },
			queues: { totalTracks },
			preload: { active: 0 },
			transitions: { active: 0 },
			leader: 0,
			follower: 0,
			activePlayers: playing,
			pausedPlayers: paused,
			connectedPlayers: connected,
			totalTracksInQueue: totalTracks,
			forwardHealthStatus: [...this.players.values()].map((p) => p.getForwardHealthStatus()),
		};
	}

	public async dispose(): Promise<void> {
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer);
			this.cleanupTimer = null;
		}
		for (const player of [...this.players.values()]) {
			await player.destroy().catch(() => {});
		}
		for (const ext of this.extensions.values()) {
			if (typeof ext?.dispose === "function") {
				await Promise.resolve(ext.dispose()).catch(() => {});
			} else if (typeof ext?.onDestroy === "function") {
				await Promise.resolve(ext.onDestroy({ playerId: "*", bus: this.bus, manager: this })).catch(() => {});
			}
		}
		this.extensions.clear();
		this.untrace();
		this.unbridge();
		this.controllers.dispose();
		this.bus.dispose();
		this.players.clear();
		this.lastActivity.clear();
		this.cache.clear();
		const root = globalThis as GlobalWithManager;
		if (root[GLOBAL_MANAGER_KEY] === this) root[GLOBAL_MANAGER_KEY] = null;
	}
}
