# 18-ai-autoplay-and-infinity

Combines three ZiPlayer ecosystem packages in one bot:

1. **`@ziplayer/infinity` (`InfinityPlugin`)**: Resolves direct URLs from TikTok, Instagram, Twitter/X, Reddit, Twitch, Vimeo,
   Bandcamp, etc. via Cobalt instances alongside `YouTubePlugin` and `SoundCloudPlugin`.
2. **`AiAutoplayExtension` (`@ziplayer/extension`)**: Uses Gemini (`GEMINI_API_KEY`) to analyze your listening history and queue
   matching recommendations when autoplay is enabled, plus supports `ai:<prompt>` search queries.
3. **`richPresenceExt` (`@ziplayer/extension`)**: Optional Discord Desktop Rich Presence integration (`ENABLE_RPC=true`) showing
   the current track, thumbnail, and timeline.

## Setup

From the repository root:

```bash
npm run setup
npm install --prefix infinity && npm run build --prefix infinity
npm install --prefix examples/18-ai-autoplay-and-infinity
```

Copy `.env.example` to `.env`, set `DISCORD_TOKEN` and `GEMINI_API_KEY`, then run:

```bash
cd examples/18-ai-autoplay-and-infinity
node index.js
```

## Commands

- `!play <song or URL>` — Play a song or a multi-platform URL (YouTube, SoundCloud, TikTok, X, Reddit, etc.)
- `!ai <mood or prompt>` — Search using the `ai:` prefix handled by `AiAutoplayExtension`
- `!autoplay` — Toggle AI-assisted autoplay on/off
- `!skip` — Skip current track
- `!queue` — View queue
- `!np` — Now playing + progress bar
- `!stop` — Stop playback and clear the queue
