/**
 * 04-search: Search without connecting to voice.
 * See ../README.md for how to run.
 */
const { PlayerManager, getManager } = require("ziplayer");
const { SoundCloudPlugin, YouTubePlugin, SpotifyPlugin, TTSPlugin } = require("@ziplayer/plugin");

(async () => {
	//main file
	new PlayerManager({
		plugins: [new TTSPlugin({ defaultLang: "vi" }), new YouTubePlugin(), new SoundCloudPlugin(), new SpotifyPlugin()],
	});
	//another file
	const mng = getManager();
	console.log(await mng.search("Ziji nightcore"));
})();
