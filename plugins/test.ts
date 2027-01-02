import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { YouTubePlugin } from "./src";

const plugin = new YouTubePlugin({
	debug: console.log,
	preferYoutubei: false,
});

const track = {
	id: "5QSIpWtBU0k",
	url: `https://www.youtube.com/watch?v=5QSIpWtBU0k`,
	title: "test",
	metadata: {},
} as any;

async function main() {
	// const video = await plugin?.getVideo?.(track);
	// await pipeline(video.stream!, createWriteStream("./test-video.mp4"));
	const audio = await plugin?.getStream?.(track);
	await pipeline(audio.stream!, createWriteStream("./test-audio.opus"));
	console.log("Done");
	// const seekAudio = await audio?.recreate?.(600000);
	// if (!seekAudio) throw new Error("Failed to seek audio");
	// await pipeline(seekAudio, createWriteStream("./test-audio-seek.opus"));
}

async function search() {
	const info = await plugin.search("https://www.youtube.com/watch?v=5QSIpWtBU0k", "auto");
	// console.log("Search results:", info.tracks[0]);
	// save the first search result to a file
	await pipeline(Readable.from([JSON.stringify(info.tracks[0], null, 2)]), createWriteStream("./search-result.txt"));
}

if (process.argv.includes("--search")) {
	search().catch(console.error);
} else {
	main().catch(console.error);
}
