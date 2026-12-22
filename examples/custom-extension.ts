import { BaseExtension, Player, PlayerManager, Track } from "ziplayer";

/**
 * Example: A tiny extension that announces basic player events
 * to the text channel saved in `player.options.userdata.channel`.
 *
 * How to use:
 *   const manager = new PlayerManager({
 *     plugins: [...],
 *     extensions: [new AutoAnnounceExt()],
 *   });
 *
 * When a player is created (manager.create) the manager calls `attach(playerId, player)`
 * and the extension hooks into events on that player.
 */
export class AutoAnnounceExt extends BaseExtension {
	name = "autoAnnounceExt";
	version = "1.0.0";

	// One instance serves every player, so it keeps no "current player": per-player state lives in the player itself
	// (or in a Map keyed by playerId) and `attach` receives the player it has to serve.
	private readonly wired = new WeakSet<Player>();

	active(): boolean {
		return true;
	}

	attach(_playerId: string, player: Player): void {
		// Avoid double-wiring
		if (this.wired.has(player)) return;
		this.wired.add(player);

		const send = (msg: string) => {
			try {
				(player.userdata as any)?.channel?.send?.(msg);
			} catch {}
		};

		player.on("trackStart", (track: Track) => {
			send(`Now playing: ${track.title}`);
		});

		player.on("trackEnd", (track: Track) => {
			send(`Finished: ${track.title}`);
		});

		player.on("queueAdd", (track: Track) => {
			send(`Added to queue: ${track.title}`);
		});

		player.on("queueEnd", () => {
			send(`Queue ended ✨`);
		});

		player.on("playerError", (err: Error, track?: Track) => {
			send(`Error${track ? ` on ${track.title}` : ""}: ${err.message}`);
		});

		this.debug(`active on guild=${player.guildId}`);
	}
}

// Example usage (uncomment to try quickly):
// const manager = new PlayerManager({
//   plugins: [],
//   extensions: [new AutoAnnounceExt()],
// });
// const player = manager.create("<guildId>", { userdata: { channel: <TextChannel> } });
// await player.connect(<VoiceChannel>);
// await player.play("never gonna give you up", "<userId>");
