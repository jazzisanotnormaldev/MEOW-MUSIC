# Tutorial - run MEOW MUSIC as your own Discord bot

This walks you from zero to a working bot. You will use your own Discord application and your own `.env`.

## 1. What you need

- Windows 10/11 (the `.bat` scripts are for Windows)
- Node.js 24 or newer - https://nodejs.org
- A Discord account
- This repository

## 2. Create your Discord application

1. Open https://discord.com/developers/applications
2. **New Application** - give it a name (e.g. "My Music Bot") - Create.
3. **Bot** tab - **Add Bot** (or Reset Token) - **Copy** the token. Treat it like a password.
4. **General Information** - copy the **Application ID**.
5. **Installation** (or OAuth2):
   - Scopes: `bot`, `applications.commands`
   - Bot permissions: Connect, Speak, Send Messages, Embed Links, Read Message History, Use Slash Commands
   - Open the generated invite link and add the bot to your server.

## 3. Configure the bot

1. In `MEOW-MUSIC/`, copy `.env.example` to `.env`.
2. Fill in:
   - `token` - your bot token
   - `id` - your Application ID
   - `NODE_HOST=127.0.0.1`, `NODE_PORT=3000`, `NODE_PASSWORD=...` (must match NodeLink)
3. Install dependencies:

```bat
cd MEOW-MUSIC
npm install
```

## 4. Start the audio server (NodeLink)

```bat
cd NodeLink
npm install
node --dns-result-order=ipv4first src/index.ts
```

It listens on port 3000 by default. Keep this window open.

## 5. Start the bot

Double-click **`start.bat`** in `MEOW-MUSIC/`, or:

```bat
cd MEOW-MUSIC
start.bat
```

The script restarts the bot automatically if it crashes. Use **`restart.bat`** to stop the running bot and start it again.

## 6. Use it in Discord

- `/play <song or link>` - play
- `/radio <song|artist|playlist>` - smart radio
- `/queue`, `/skip`, `/pause`, `/resume`, `/seek`, `/loop`, `/shuffle`
- `/247` - keep the bot in your voice channel

## 7. Troubleshooting

| Problem | Check |
|---|---|
| Bot offline | `start.bat` window open? Token correct? |
| No audio | NodeLink running on `NODE_HOST:NODE_PORT`? Password matches? |
| Bot joins but no sound | Are you in the same voice channel? Is the node connected? |
| `Cannot find module` | run `npm install` in both folders |

## 8. Keep it running

Use `start.bat` as your launcher (it restarts on crash), or register it as a Windows task/service. For a restart after code changes, run `restart.bat`.
