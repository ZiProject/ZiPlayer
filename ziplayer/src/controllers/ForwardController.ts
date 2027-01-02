import type { Bus, ExecContext } from "../bus";
import type { ForwardHealthStatus } from "../types";
import type { ConnectionController } from "./ConnectionController";

interface ForwardEntry {
	leaderId: string | null;
	followers: Set<string>;
}

/**
 * Manages leader-follower audio forwarding (`forward.subscribe`).
 */
export class ForwardController {
	private readonly entries = new Map<string, ForwardEntry>();

	public constructor(
		private readonly bus: Bus,
		private readonly connections: ConnectionController,
	) {
		this.register();
	}

	private ensure(playerId: string): ForwardEntry {
		let entry = this.entries.get(playerId);
		if (!entry) {
			entry = { leaderId: null, followers: new Set() };
			this.entries.set(playerId, entry);
		}
		return entry;
	}

	public isForwarding(playerId: string): boolean {
		return Boolean(this.entries.get(playerId)?.leaderId);
	}

	public getLeaderId(playerId: string): string | null {
		return this.entries.get(playerId)?.leaderId ?? null;
	}

	public getFollowerIds(playerId: string): string[] {
		return [...(this.entries.get(playerId)?.followers ?? [])];
	}

	public getStatus(playerId: string): ForwardHealthStatus {
		const entry = this.entries.get(playerId);
		const conn = this.connections.get(playerId);
		if (entry?.leaderId) {
			return {
				guildId: playerId,
				healthy: Boolean(conn?.discord),
				role: "follower",
				issues: conn?.discord ? [] : ["Follower has no Discord voice connection"],
				details: {
					leaderId: entry.leaderId,
					connectionState: conn?.discord?.state?.status,
				},
			};
		}
		if (entry && entry.followers.size > 0) {
			return {
				guildId: playerId,
				healthy: true,
				role: "leader",
				issues: [],
				details: {
					followerCount: entry.followers.size,
					connectionState: conn?.discord?.state?.status,
				},
			};
		}
		return {
			guildId: playerId,
			healthy: true,
			role: "none",
			issues: [],
			details: {},
		};
	}

	public detach(playerId: string): void {
		this.unsubscribe(playerId, "detach");
		const entry = this.entries.get(playerId);
		if (entry) {
			for (const followerId of [...entry.followers]) {
				this.unsubscribe(followerId, "leader_destroyed");
			}
		}
		this.entries.delete(playerId);
	}

	public rekey(oldId: string, newId: string): void {
		const entry = this.entries.get(oldId);
		if (!entry) return;
		this.entries.delete(oldId);
		this.entries.set(newId, entry);
		if (entry.leaderId) {
			const leaderEntry = this.entries.get(entry.leaderId);
			if (leaderEntry) {
				leaderEntry.followers.delete(oldId);
				leaderEntry.followers.add(newId);
			}
		}
		for (const followerId of entry.followers) {
			const fEntry = this.entries.get(followerId);
			if (fEntry && fEntry.leaderId === oldId) fEntry.leaderId = newId;
		}
	}

	public dispose(): void {
		this.bus.unregOwner("ForwardController");
		this.entries.clear();
	}

	private subscribe(followerId: string, leaderId: string): boolean {
		if (followerId === leaderId) throw new Error("Cannot subscribe a player to itself");
		if (this.entries.get(leaderId)?.leaderId) {
			throw new Error(`Cannot subscribe to "${leaderId}": it is already following another player`);
		}
		if ((this.entries.get(followerId)?.followers.size ?? 0) > 0) {
			throw new Error(`Cannot subscribe "${followerId}": it already has followers`);
		}
		const leaderSlot = this.connections.get(leaderId);
		const followerSlot = this.connections.get(followerId);
		if (!leaderSlot?.audioPlayer || !followerSlot?.discord) return false;

		this.unsubscribe(followerId, "rebind");
		const followerEntry = this.ensure(followerId);
		const leaderEntry = this.ensure(leaderId);

		followerSlot.discordSub?.unsubscribe();
		followerSlot.discordSub = followerSlot.discord.subscribe(leaderSlot.audioPlayer) ?? null;
		followerEntry.leaderId = leaderId;
		leaderEntry.followers.add(followerId);

		this.bus.emit(followerId, "forward.started", { leaderId, followerId }, "ForwardController");
		return true;
	}

	private unsubscribe(followerId: string, reason?: string): void {
		const entry = this.entries.get(followerId);
		if (!entry?.leaderId) return;
		const leaderId = entry.leaderId;
		entry.leaderId = null;
		this.entries.get(leaderId)?.followers.delete(followerId);

		const followerSlot = this.connections.get(followerId);
		if (followerSlot?.discordSub) {
			try {
				followerSlot.discordSub.unsubscribe();
			} catch {}
			followerSlot.discordSub = null;
			if (followerSlot.discord && followerSlot.audioPlayer) {
				followerSlot.discordSub = followerSlot.discord.subscribe(followerSlot.audioPlayer) ?? null;
			}
		}
		this.bus.emit(followerId, "forward.ended", { leaderId, followerId, reason }, "ForwardController");
	}

	private register(): void {
		this.bus.on("conn.closed", (payload: { kind?: string; replacing?: boolean } | undefined, meta) => {
			if (payload?.kind !== "discord" || payload?.replacing) return;
			if (meta.playerId && this.isForwarding(meta.playerId)) {
				this.unsubscribe(meta.playerId, "disconnected");
			}
		});

		this.bus.register("ForwardController", "forward.subscribe", (ctx: ExecContext<{ followerId?: string; leaderId: string }>) => {
			const followerId = ctx.input?.followerId ?? ctx.playerId;
			if (!followerId || !ctx.input?.leaderId) return false;
			return this.subscribe(followerId, ctx.input.leaderId);
		});

		this.bus.register(
			"ForwardController",
			"forward.unsubscribe",
			(ctx: ExecContext<{ followerId?: string; reason?: string }>) => {
				const followerId = ctx.input?.followerId ?? ctx.playerId;
				if (!followerId) return;
				this.unsubscribe(followerId, ctx.input?.reason);
			},
		);

		this.bus.register("ForwardController", "forward.status", (ctx: ExecContext<{ playerId?: string }>) => {
			const playerId = ctx.input?.playerId ?? ctx.playerId;
			return playerId ? this.getStatus(playerId) : undefined;
		});
	}
}
