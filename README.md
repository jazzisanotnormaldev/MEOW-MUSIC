# MEOW MUSIC

A Discord music bot with a NodeLink audio backend - crisp playback, smart radio and clean queue control.

## Features

- **Gapless playback with true crossfade** - the next song starts before the current one ends, with no silence between tracks (our standout)
- High-quality Opus playback through NodeLink (Lavalink v4 compatible)
- Smart Radio: start a station from a song, artist or playlist and tune it with thumbs up/down
- Autoplay that avoids repeats and prefers official audio over music videos
- 24/7 mode with automatic rejoin and voice-session recovery
- Queue control: jump, skip, move, shuffle, loop, seek
- Synced karaoke lyrics
- Playlists, radio preferences and now-playing notifications

## Stack

| Part | Technology |
|---|---|
| Bot | Node.js 24, TypeScript, Seyfert v5 |
| Audio server | NodeLink (Lavalink v4 protocol) |
| Client library | Aqualink |
| Storage | SQLite |

## Repository layout

```
MEOW-MUSIC/   Discord bot (commands, events, shared modules, admin API)
NodeLink/     Audio server (sources, playback, cluster workers)
```

## Requirements

- Node.js 24 or newer
- ffmpeg only for sources that need it (YouTube and most sources stream natively)

## Setup

### Bot

```bash
cd MEOW-MUSIC
npm install
cp .env.example .env   # fill in your own values
npm start
```

### Audio server

```bash
cd NodeLink
npm install
node --dns-result-order=ipv4first src/index.ts
```

The bot connects to NodeLink over its REST/WebSocket API (`/v4/*`).

## Configuration

Both services read their settings from environment variables (`.env`) and, for NodeLink, `config.ts`.
Never commit real tokens or passwords - `.env` is ignored by git.

Typical bot variables: `token`, `id`, `NODE_HOST`, `NODE_PORT`, `NODE_PASSWORD`, `NODE_SECURE`, `PREFIX`,
`SUPERUSER_IDS`, `PLAYBACK_AUTO_RECOVER`, `PLAYBACK_DEBUG`.

## Credits

Built on NodeLink and Kenium Music, with many improvements and new features.
See [CREDITS](CREDITS) for details.

## License

MIT - see [LICENSE](LICENSE).
