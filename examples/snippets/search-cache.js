const { PlayerManager } = require("ziplayer");
const { YouTubePlugin } = require("@ziplayer/plugin");

// Run the same search twice and compare how long each one takes.
async function main() {
	const manager = new PlayerManager({ plugins: [new YouTubePlugin()], extractorTimeout: 10000 });

	for (const label of ["first search", "second search"]) {
		const start = Date.now();
		const result = await manager.search("lofi hip hop", "user123");
		console.log(`${label}: ${result.tracks.length} tracks in ${Date.now() - start}ms`);
	}
}

main().catch(console.error);
