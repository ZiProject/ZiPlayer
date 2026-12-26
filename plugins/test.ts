import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

import { YouTubePlugin } from "./src";

const plugin = new YouTubePlugin({
	debug: console.log,
	preferYoutubei: false,
});

const track = {
	id: "aKyih5XKJzE",
	url: `https://www.youtube.com/watch?v=${"aKyih5XKJzE"}`,
	title: "test",
	metadata: {},
} as any;

async function main() {
	// const video = await plugin?.getVideo?.(track);
	// await pipeline(video.stream!, createWriteStream("./test-video.mp4"));
	const audio = await plugin?.getStream?.(track);
	await pipeline(audio.stream!, createWriteStream("./test-audio.opus"));
	console.log("Done");
	const seekAudio = await audio?.recreate?.(600000);
	if (!seekAudio) throw new Error("Failed to seek audio");
	await pipeline(seekAudio, createWriteStream("./test-audio-seek.opus"));
}

main().catch(console.error);
