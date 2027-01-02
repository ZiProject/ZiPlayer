# 16-slash-commands

Discord music bot using **Slash Commands** (`/play`, `/skip`, `/pause`, `/resume`, `/queue`, `/nowplaying`, `/volume`, `/stop`,
`/leave`), **live search autocomplete**, and **`AttachmentsPlugin`** for playing uploaded audio files.

## Setup

From the repository root:

```bash
npm run setup
npm install --prefix examples/16-slash-commands
```

Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN` (and optionally `GUILD_ID` for instant guild command registration):

```bash
cd examples/16-slash-commands
node index.js
```

## Commands

- `/play query:<song or url>` — Search with live autocomplete or paste a URL
- `/play attachment:<audio file>` — Play an uploaded audio file via `AttachmentsPlugin`
- `/skip` — Skip the current track
- `/pause` / `/resume` — Pause or resume playback
- `/queue` — Show the current track and upcoming queue
- `/nowplaying` — Show the progress bar for the current track
- `/volume level:<0-100>` — View or set volume
- `/stop` — Stop playback and clear the queue
- `/leave` — Destroy the player and leave the voice channel
