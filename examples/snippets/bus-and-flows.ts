import { PlayerManager, code, exec, flow, type Track } from "ziplayer";

/**
 * Example: Bus & Flow orchestration in ZiPlayer
 *
 * Demonstrates:
 * 1. Patching built-in flows during PlayerManager construction (`options.flows`)
 * 2. Runtime patching with `manager.flows.patch()`, inspecting with `describe()`, and reverting with `unpatch()`
 * 3. Defining and running a custom flow with `flow(...)`, `manager.flows.define()`, and `manager.flows.run()`
 * 4. Listening to bus events (`manager.bus.on`) and trace records (`manager.bus.onTrace`)
 */
async function main() {
	// 1. Patch built-in flows when creating PlayerManager
	const manager = new PlayerManager({
		flows: {
			"play.start": (f) => {
				// Run custom logic right before `track.load`
				f.insertBefore(
					"track.load",
					code("example.beforeLoad", {
						run: (ctx) => {
							console.log(`[flow:play.start] Loading track: ${ctx.state.track?.title ?? "unknown"}`);
						},
					}),
				);

				// Append an optional audit step after `audio.play`
				f.insertAfter("audio.play", exec("example.auditPlayback", { optional: true }));

				// Increase timeout for `stream.get`
				f.configure("stream.get", { timeoutMs: 25_000 });
			},
		},
	});

	// Register bus handlers for custom exec steps
	manager.bus.reg("example.auditPlayback", (ctx) => {
		console.log(`[bus:audit] Started playback for player=${ctx.playerId}`);
	});

	// Subscribe to bus events and execution traces
	const unlisten = manager.bus.on("custom.announced", (payload, meta) => {
		console.log(`[bus:event] ${meta.type} player=${meta.playerId}`, payload);
	});

	const untrace = manager.bus.onTrace((record) => {
		if (record.name.startsWith("custom.")) {
			console.log(`[bus:trace] ${record.kind} ${record.name} status=${record.status} (${record.durationMs.toFixed(2)}ms)`);
		}
	});

	// 2. Patch a flow dynamically at runtime, inspect it, then revert
	manager.bus.reg("example.logQueued", (ctx) => {
		console.log(`[bus:queued] ${ctx.input?.track?.title ?? ctx.input?.query}`);
	});

	const unpatch = manager.flows.patch("play.request", (f) => {
		f.insertAfter("queue.add", exec("example.logQueued", { optional: true }));
	});

	console.log("=== Patched play.request flow ===");
	console.log(manager.flows.describe("play.request"));

	// Revert just this patch (or call `manager.flows.reset("play.request")` to drop all patches)
	unpatch();

	// 3. Define and run a custom flow
	const customPlayFlow = flow("custom.playWithPrecheck")
		.lane({ key: "custom-play", policy: "queue" })
		.timeoutMs(10_000)
		.code("custom.validateQuery", {
			run: (ctx) => {
				const query = String(ctx.state.query ?? "").trim();
				ctx.state.isValid = query.length > 0;
				ctx.state.query = query;
			},
		})
		.if(
			(s) => Boolean(s.isValid),
			(b) =>
				b
					.exec("custom.resolveTrack", { require: true, out: "track" })
					.emit("custom.announced", (s) => ({ title: (s.track as Track | undefined)?.title ?? s.query })),
		)
		.build();

	manager.bus.reg("custom.resolveTrack", (ctx) => {
		const track: Track = {
			id: "demo-1",
			title: `Demo: ${ctx.input?.query}`,
			url: "https://example.com/demo.mp3",
			duration: 180_000,
			requestedBy: "example-user",
			source: "custom",
		};
		return track;
	});

	manager.flows.define(customPlayFlow);

	console.log("\n=== Custom flow tree ===");
	console.log(manager.flows.describe("custom.playWithPrecheck"));

	const player = await manager.create("example-guild");
	const finalState = await manager.flows.run(
		"custom.playWithPrecheck",
		{
			playerId: player.id,
			player: player.handle(),
			query: "lofi chill beats",
		},
		{ playerId: player.id },
	);

	console.log("\n=== Custom flow result ===");
	console.log("Resolved track:", finalState.track?.title);

	unlisten();
	untrace();
	await manager.destroy();
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
