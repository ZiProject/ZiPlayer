import { PlaybackMode, type Track, type ForwardHealthStatus } from "../types";
import { AudioPlayerStatus } from "@discordjs/voice";
import type { Bus } from "../structures/Bus";
import { playerDataMap, readPlayerNamespace } from "../structures/PlayerDataRegistry";
import { PLAYER_QUERY, PLAYER_RPC, BUS_EVENT, PLAYER_ACTION, CONTROLLER_RPC } from "../structures/BusContract";
import type { DebugLogger } from "../types";

interface ForwardState {
	leaderId?: string;
	followers: Set<string>;
	mode: PlaybackMode;
}

/** Shared singleton controller for leader/follower voice subscriptions; state lives
 *  in each player's `data` Map. Since every player shares
 *  the same Bus, cross-player coordination is just a bus call addressed to
 *  the other player's id — no separate per-player bus lookup is needed. */
export class ForwardController {
	private get states(): Map<string, ForwardState> {
		return playerDataMap(this.bus, "controller.forward.states");
	}
	private get leaderSubscriptions(): Map<string, Array<() => void>> {
		return playerDataMap(this.bus, "controller.forward.leaderSubscriptions");
	}
	private disposed = false;
	private readonly debug: DebugLogger;

	constructor(
		private readonly bus: Bus,
		options: { debug?: DebugLogger } = {},
	) {
		this.debug = options.debug ?? (() => undefined);
		bus.registerRpc<void, ForwardHealthStatus>(PLAYER_RPC.forwardHealth, (_req, ctx) => this.healthStatus(ctx.playerId));
		bus.registerRpc<{ leader: unknown; options?: { forwardMode?: boolean } }, boolean>(
			PLAYER_RPC.forwardSubscribe,
			({ leader, options: forwardOptions }, ctx) => this.subscribeTo(ctx.playerId, leader as any, forwardOptions),
		);
		bus.registerRpc<{ reason?: string }, boolean>(PLAYER_RPC.forwardUnsubscribe, ({ reason }, ctx) =>
			this.unsubscribeForward(ctx.playerId, reason),
		);
		bus.registerRpc<{ playerId: string; leaderId: string }, boolean>(PLAYER_RPC.forwardAddFollower, ({ playerId }, ctx) => {
			this.addFollower(ctx.playerId, playerId);
			return true;
		});
		bus.registerRpc<{ playerId: string; leaderId: string }, boolean>(PLAYER_RPC.forwardRemoveFollower, ({ playerId }, ctx) => {
			this.removeFollower(ctx.playerId, playerId);
			return true;
		});
		bus.registerRpc<{ mode: PlaybackMode }, void>(CONTROLLER_RPC.playbackModeSet, ({ mode }, ctx) =>
			this.setMode(ctx.playerId, mode),
		);
		bus.registerQuery(PLAYER_QUERY.playbackMode, (playerId) => this.state(playerId).mode);
		bus.registerQuery(PLAYER_QUERY.forwardLeader, (playerId) => {
			const leaderId = this.state(playerId).leaderId;
			return leaderId ? ({ guildId: leaderId, playerId: leaderId } as any) : null;
		});
		bus.registerQuery(PLAYER_QUERY.forwardLeaderId, (playerId) => this.state(playerId).leaderId ?? null);
		bus.registerQuery(PLAYER_QUERY.forwardFollowers, (playerId) => this.state(playerId).followers as any);
	}

	attach(playerId: string): void {
		if (this.states.has(playerId)) this.detach(playerId);
		this.states.set(playerId, { leaderId: undefined, followers: new Set(), mode: PlaybackMode.NATIVE });
	}
	aggregateSnapshot(): { leader: number; follower: number; healthStatus: ForwardHealthStatus[] } {
		let leader = 0;
		let follower = 0;
		const healthStatus: ForwardHealthStatus[] = [];
		for (const playerId of this.states.keys()) {
			const status = this.healthStatus(playerId);
			healthStatus.push(status);
			if (status.role === "leader") leader++;
			if (status.role === "follower") follower++;
		}
		return { leader, follower, healthStatus };
	}
	detach(playerId: string): void {
		this.clearFollowers(playerId);
		this.unsubscribeForward(playerId, "controller disposed");
		this.cleanupLeaderSubscription(playerId);
		this.states.delete(playerId);
	}
	dispose(): void {
		this.disposed = true;
		for (const unsubList of this.leaderSubscriptions.values()) {
			for (const unsub of unsubList) unsub();
		}
		this.leaderSubscriptions.clear();
		for (const playerId of [...this.states.keys()]) this.detach(playerId);
	}

	/**
	 * Reads the state slice for `playerId`. Only `attach()` may create a persistent entry —
	 * a call for a playerId that was never attached (or was already `detach()`ed) gets a
	 * throwaway default instead of silently resurrecting a permanent `Map` entry that no
	 * future `detach()` would ever know to clean up.
	 */
	private state(playerId: string): ForwardState {
		return this.states.get(playerId) ?? { leaderId: undefined, followers: new Set(), mode: PlaybackMode.NATIVE };
	}

	healthStatus(playerId: string): ForwardHealthStatus {
		const state = this.state(playerId);
		const role: ForwardHealthStatus["role"] =
			this.isLeader(playerId) ? "leader"
			: this.isFollower(playerId) ? "follower"
			: "none";
		const issues: string[] = [];
		if (role === "leader") {
			for (const followerId of state.followers) {
				const followerConn = readPlayerNamespace<{ connection?: any }>(this.bus, followerId, "controller.connection.slots");
				const hasConn = followerConn ? Boolean(followerConn.connection) : Boolean(this.bus.querySync(followerId, PLAYER_QUERY.voiceConnection));
				if (!hasConn) issues.push(followerId);
			}
		} else if (role === "follower" && !state.leaderId) {
			issues.push("missing leader");
		}
		const myConnSlot = readPlayerNamespace<{ connection?: any }>(this.bus, playerId, "controller.connection.slots");
		const myPlaybackSlot = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, playerId, "controller.playback.slots");
		const connectionState =
			myConnSlot !== undefined ?
				(myConnSlot.connection?.state?.status ?? null)
			:	this.bus.querySync(playerId, PLAYER_QUERY.connectionState);
		const audioPlayerState =
			myPlaybackSlot?.audioPlayer ?
				(myPlaybackSlot.audioPlayer.state?.status ?? AudioPlayerStatus.Idle)
			: this.bus.querySync(playerId, PLAYER_QUERY.isPlaying) ? AudioPlayerStatus.Playing
			: this.bus.querySync(playerId, PLAYER_QUERY.isPaused) ? AudioPlayerStatus.Paused
			: AudioPlayerStatus.Idle;
		return {
			guildId: playerId,
			healthy: role === "leader" ? true : issues.length === 0,
			role,
			issues,
			details: {
				leaderId: state.leaderId,
				followerCount: state.followers.size,
				connectionState,
				audioPlayerState,
			},
		};
	}

	playbackMode(playerId: string): PlaybackMode {
		return this.state(playerId).mode;
	}
	setMode(playerId: string, mode: PlaybackMode): void {
		const s = this.state(playerId);
		if (s.mode === PlaybackMode.FORWARD && mode !== PlaybackMode.NATIVE) return;
		s.mode = mode;
	}
	forwardLeader(playerId: string): any {
		const leaderId = this.state(playerId).leaderId;
		return leaderId ? { guildId: leaderId, playerId: leaderId } : null;
	}
	forwardFollowers(playerId: string): ReadonlySet<string> {
		return this.state(playerId).followers;
	}
	isFollower(playerId: string): boolean {
		return Boolean(this.state(playerId).leaderId);
	}
	isLeader(playerId: string): boolean {
		return this.state(playerId).followers.size > 0;
	}

	async subscribeTo(playerId: string, leader: any, options?: { forwardMode?: boolean }): Promise<boolean> {
		const state = this.state(playerId);
		if (this.disposed || !leader) return false;
		const rawLeaderId =
			typeof leader === "string" ? leader : (leader.routingPlayerId ?? leader.guildId ?? leader.id ?? leader.playerId);
		const leaderId = typeof rawLeaderId === "string" ? this.bus.resolvePlayerId(rawLeaderId) : rawLeaderId;
		if (!leaderId || leaderId === playerId || !this.states.has(leaderId)) return false;

		const leaderForward = this.states.get(leaderId);
		const leaderMode = leaderForward?.mode ?? this.bus.querySync(leaderId, PLAYER_QUERY.playbackMode);
		const leaderLeader =
			leaderForward?.leaderId ??
			this.bus.querySync(leaderId, PLAYER_QUERY.forwardLeaderId) ??
			this.bus.querySync(leaderId, PLAYER_QUERY.forwardLeader);
		if (leaderMode === PlaybackMode.FORWARD || leaderLeader) return false;

		// Only the follower needs a Discord voice connection (it is what plays the leader's audio).
		// The leader just has to own an AudioPlayer: it may feed WebAudio outputs only.
		const myConnSlot = readPlayerNamespace<{ connection?: any }>(this.bus, playerId, "controller.connection.slots");
		const myConn = myConnSlot !== undefined ? myConnSlot.connection : this.bus.querySync(playerId, PLAYER_QUERY.voiceConnection);
		if (!myConn) return false;

		const leaderPlayback = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, leaderId, "controller.playback.slots");
		const playerPlayback = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, playerId, "controller.playback.slots");
		const leaderAudioPlayer =
			leaderPlayback !== undefined ? leaderPlayback.audioPlayer : this.bus.querySync(leaderId, PLAYER_QUERY.audioPlayer);
		const playerAudioPlayer =
			playerPlayback !== undefined ? playerPlayback.audioPlayer : this.bus.querySync(playerId, PLAYER_QUERY.audioPlayer);
		if (!leaderAudioPlayer || !playerAudioPlayer) return false;

		this.unsubscribeForward(playerId, `replaced by ${leaderId}`);

		state.leaderId = leaderId;
		this.addFollower(leaderId, playerId);
		state.mode = (options?.forwardMode ?? true) ? PlaybackMode.FORWARD : PlaybackMode.NATIVE;

		try {
			try {
				await this.bus.action(playerId, { type: PLAYER_ACTION.stop });
			} catch (stopErr) {
				this.debug("[Forward] Stop error during subscribeTo:", stopErr);
			}
			this.clearFollowers(playerId, `leader changed to ${leaderId}`);
			this.bus.requestRpcSync(playerId, PLAYER_RPC.queueClear, undefined);
			const leaderQueue = readPlayerNamespace<{ currentTrack?: Track | null }>(this.bus, leaderId, "controller.queue.states");
			const track = (
				leaderQueue !== undefined ? leaderQueue.currentTrack : this.bus.querySync(leaderId, PLAYER_QUERY.currentTrack)
			) as Track | null | undefined;
			if (track) this.bus.requestRpcSync(playerId, PLAYER_RPC.queueSetCurrent, { track });
			if (state.mode === PlaybackMode.FORWARD) {
				this.bus.requestRpcSync(playerId, PLAYER_RPC.connectionSetAudioPlayer, { audioPlayer: leaderAudioPlayer });
			}
			const leaderVolumeState = readPlayerNamespace<{ volume?: number }>(this.bus, leaderId, "controller.volume.states");
			const leaderVolume =
				leaderVolumeState !== undefined ? leaderVolumeState.volume : this.bus.querySync(leaderId, PLAYER_QUERY.volume);
			if (typeof leaderVolume === "number") this.bus.requestRpcSync(playerId, PLAYER_RPC.volumeSet, { value: leaderVolume });

			const leaderObj =
				typeof leader === "object" && leader !== null ? leader : ({ guildId: leaderId, playerId: leaderId } as any);
			this.bus.event(playerId, { type: BUS_EVENT.forwardModeStart, leader: leaderObj });
			return true;
		} catch (error) {
			this.debug("[Forward] subscribe error:", error);
			this.removeFollower(leaderId, playerId);
			state.leaderId = undefined;
			state.mode = PlaybackMode.NATIVE;
			try {
				if (playerAudioPlayer)
					this.bus.requestRpcSync(playerId, PLAYER_RPC.connectionSetAudioPlayer, { audioPlayer: playerAudioPlayer });
			} catch {}
			return false;
		}
	}

	unsubscribeForward(playerId: string, reason?: string): boolean {
		const state = this.state(playerId);
		const leaderId = state.leaderId;
		if (!leaderId) return false;
		this.removeFollower(leaderId, playerId);
		state.leaderId = undefined;
		state.mode = PlaybackMode.NATIVE;
		try {
			const playback = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, playerId, "controller.playback.slots");
			const audioPlayer = playback !== undefined ? playback.audioPlayer : this.bus.querySync(playerId, PLAYER_QUERY.audioPlayer);
			if (audioPlayer) this.bus.requestRpcSync(playerId, PLAYER_RPC.connectionSetAudioPlayer, { audioPlayer });
		} catch {}
		this.bus.requestRpcSync(playerId, PLAYER_RPC.queueClear, undefined);
		const leaderObj = { guildId: leaderId, playerId: leaderId } as any;
		this.bus.event(playerId, { type: BUS_EVENT.forwardModeEnd, leader: leaderObj, reason });
		return true;
	}

	addFollower(leaderId: string, followerId: string): void {
		if (this.disposed || followerId === leaderId) return;
		this.state(leaderId).followers.add(followerId);
		this.ensureLeaderSubscribed(leaderId);
	}

	removeFollower(leaderId: string, followerId: string): void {
		const leaderState = this.states.get(leaderId);
		if (leaderState) {
			leaderState.followers.delete(followerId);
			if (leaderState.followers.size === 0) {
				this.cleanupLeaderSubscription(leaderId);
			}
		}
	}

	clearFollowers(playerId: string, reason = "leader destroyed"): void {
		const state = this.state(playerId);
		for (const followerId of [...state.followers]) {
			if (this.states.has(followerId)) this.unsubscribeForward(followerId, reason);
		}
		state.followers.clear();
		this.cleanupLeaderSubscription(playerId);
	}

	private ensureLeaderSubscribed(leaderId: string): void {
		if (this.leaderSubscriptions.has(leaderId)) return;
		const unsubs: Array<() => void> = [];

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.trackStarted, (event) => {
				const leaderPlayback = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, leaderId, "controller.playback.slots");
				const leaderAudioPlayer =
					leaderPlayback !== undefined ? leaderPlayback.audioPlayer : this.bus.querySync(leaderId, PLAYER_QUERY.audioPlayer);
				for (const fId of this.state(leaderId).followers) {
					try {
						this.bus.requestRpcSync(fId, PLAYER_RPC.queueClear, undefined);
						if (leaderAudioPlayer) {
							this.bus.requestRpcSync(fId, PLAYER_RPC.connectionSetAudioPlayer, { audioPlayer: leaderAudioPlayer });
						}
						if (event.track) {
							this.bus.requestRpcSync(fId, PLAYER_RPC.queueSetCurrent, { track: event.track });
						}
						this.bus.event(fId, {
							type: BUS_EVENT.trackStarted,
							session: event.session,
							track: event.track,
						});
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on trackStarted:`, e);
					}
				}
			}),
		);

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.trackEnd, (event) => {
				for (const fId of this.state(leaderId).followers) {
					try {
						this.bus.event(fId, {
							type: BUS_EVENT.trackEnd,
							session: event.session,
						});
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on trackEnd:`, e);
					}
				}
			}),
		);

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.playerPause, (event) => {
				for (const fId of this.state(leaderId).followers) {
					try {
						this.bus.event(fId, {
							type: BUS_EVENT.playerPause,
							track: event.track,
						});
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on playerPause:`, e);
					}
				}
			}),
		);

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.playerResume, (event) => {
				for (const fId of this.state(leaderId).followers) {
					try {
						this.bus.event(fId, {
							type: BUS_EVENT.playerResume,
							track: event.track,
						});
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on playerResume:`, e);
					}
				}
			}),
		);

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.playerStop, () => {
				for (const fId of this.state(leaderId).followers) {
					try {
						const followerPlayback = readPlayerNamespace<{ audioPlayer?: any }>(this.bus, fId, "controller.playback.slots");
						const followerAudioPlayer =
							followerPlayback !== undefined ? followerPlayback.audioPlayer : this.bus.querySync(fId, PLAYER_QUERY.audioPlayer);
						if (followerAudioPlayer) {
							this.bus.requestRpcSync(fId, PLAYER_RPC.connectionSetAudioPlayer, { audioPlayer: followerAudioPlayer });
						}
						void this.bus.action(fId, { type: PLAYER_ACTION.stop });
						this.bus.event(fId, { type: BUS_EVENT.playerStop });
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on playerStop:`, e);
					}
				}
			}),
		);

		unsubs.push(
			this.bus.subscribe(leaderId, BUS_EVENT.volumeRequested, (event) => {
				for (const fId of this.state(leaderId).followers) {
					try {
						this.bus.requestRpcSync(fId, PLAYER_RPC.volumeSet, { value: event.newVolume });
					} catch (e) {
						this.debug(`[Forward] Failed to sync follower ${fId} on volumeRequested:`, e);
					}
				}
			}),
		);

		this.leaderSubscriptions.set(leaderId, unsubs);
	}

	private cleanupLeaderSubscription(leaderId: string): void {
		const unsubs = this.leaderSubscriptions.get(leaderId);
		if (unsubs) {
			for (const unsub of unsubs) unsub();
			this.leaderSubscriptions.delete(leaderId);
		}
	}
}
