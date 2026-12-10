import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/index.ts"],
	format: ["cjs", "esm"],
	outDir: "dist",
	// `tsup --no-dts` (build:fast) skips the slow declaration build; tests only need JS.
	dts: true,
	sourcemap: true,
	clean: true,
	target: "es2022",
	platform: "node",
	external: [
		"@zibot/scdl",
		"@ziplayer/tts",
		"axios",
		"bgutils-js",
		"file-type",
		"googlevideo",
		"jsdom",
		"mime-types",
		"music-metadata",
		"spotify-url-info",
		"youtubei.js",
		"ziplayer",
	],
	bundle: true,
	minify: false,
});
