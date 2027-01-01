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
	external: ["axios", "discord.js", "opusscript", "prism-media", "stream", "ws", "ziplayer"],
	bundle: true,
	minify: false,
});
