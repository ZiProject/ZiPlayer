# 17-smart-audio-pipeline

Demonstrates ZiPlayer's advanced audio pipeline options:

- **Preload (`preload`)**: Pre-buffers the next track in the queue for instant transitions.
- **Crossfade & Smart Transition (`crossfade`, `smartTransition`)**: Smoothly blends tracks with genre-aware / beat-aligned
  durations.
- **Loudness Normalization (`loudnessNormalization`)**: Targets `-14` LUFS with configurable boost/cut caps and a limiter ceiling.
- **Anti-Stuck Recovery (`antiStuck`)**: Automatically retries or falls back to lower quality if a stream stalls.
- **Track Middleware (`trackMiddleware`)**: Cleans up noisy title suffixes before tracks enter the queue.

## Setup

From the repository root:

```bash
npm run setup
npm install --prefix examples/17-smart-audio-pipeline
```

Copy `.env.example` to `.env`, set `DISCORD_TOKEN`, and run:

```bash
cd examples/17-smart-audio-pipeline
node index.js
```

## Commands

- `!play <song or url>` — Enqueue a track with the smart audio pipeline enabled
- `!skip` — Skip to the next track
- `!queue` — Show upcoming tracks
- `!np` — Show current track and progress bar
- `!status` — Inspect playback time, volume, and pipeline configuration
- `!stop` / `!leave` — Stop or disconnect
