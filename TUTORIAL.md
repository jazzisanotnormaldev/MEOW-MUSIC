# 🐈 MEOW MUSIC - your own Discord music bot

> A complete walkthrough: from zero to a bot playing music in your server.
> Time needed: ~15 minutes.

**Contents**
1. [What you need](#1-what-you-need)
2. [Create your Discord application](#2-create-your-discord-application)
3. [Configure the bot](#3-configure-the-bot)
4. [Start the audio server (NodeLink)](#4-start-the-audio-server-nodelink)
5. [Start the bot](#5-start-the-bot)
6. [Use it in Discord](#6-use-it-in-discord)
7. [Troubleshooting](#7-troubleshooting)
8. [Keep it running](#8-keep-it-running)

---

## 1. What you need

| Item | Where |
|---|---|
| Windows 10/11 | your PC |
| Node.js 24+ | https://nodejs.org |
| Discord account | https://discord.com |
| This repository | cloned or downloaded |

---

## 2. Create your Discord application

1. Open https://discord.com/developers/applications
2. **New Application** → name it (e.g. `My Music Bot`) → **Create**
3. **Bot** tab → **Add Bot** (or **Reset Token**) → **Copy** the token
   > ⚠️ The token is a password. Never share it, never commit it.
4. **General Information** → copy the **Application ID**
5. **Installation** (or OAuth2):
   - Scopes: `bot`, `applications.commands`
   - Permissions: Connect, Speak, Send Messages, Embed Links, Read Message History, Use Slash Commands
6. Open the generated **invite link** and add the bot to your server

---

## 3. Configure the bot

```bat
cd MEOW-MUSIC
copy .env.example .env
npm install
```

Edit `.env`:

```ini
token=YOUR_BOT_TOKEN
id=YOUR_APPLICATION_ID
NODE_HOST=127.0.0.1
NODE_PORT=3000
NODE_PASSWORD=your_node_password
```

`NODE_PASSWORD` must match the password in NodeLink's `config.ts`.

---

## 4. Start the audio server (NodeLink)

```bat
cd NodeLink
npm install
node --dns-result-order=ipv4first src/index.ts
```

It listens on port `3000` by default. **Keep this window open** while the bot runs.

---

## 5. Start the bot

Double-click **`start.bat`** in `MEOW-MUSIC/`, or:

```bat
cd MEOW-MUSIC
start.bat
```

- `start.bat` restarts the bot automatically after a crash.
- `restart.bat` stops the running bot and starts it again (use after code changes).

---

## 6. Use it in Discord

| Command | What it does |
|---|---|
| `/play <song or link>` | Play music |
| `/radio <song \| artist \| playlist>` | Smart radio (👍/👎 tunes it) |
| `/queue`, `/skip`, `/pause`, `/resume` | Queue control |
| `/seek`, `/loop`, `/shuffle`, `/jump` | Playback control |
| `/247` | Keep the bot in your voice channel |
| `/filters karaoke` | Karaoke filter |

---

## 7. Troubleshooting

| Problem | Check |
|---|---|
| Bot offline | Is the `start.bat` window open? Is the token correct? |
| No audio | Is NodeLink running on `NODE_HOST:NODE_PORT`? Does the password match? |
| Bot joins, no sound | Are you in the same voice channel? Is the node connected? |
| `Cannot find module` | Run `npm install` in both folders |
| Commands missing | Re-invite with the `applications.commands` scope |

---

## 8. Keep it running

- Use **`start.bat`** as the launcher (auto-restarts on crash).
- After code changes run **`restart.bat`**.
- To start automatically with Windows, add a shortcut to `start.bat` in
  `shell:startup` (Win+R → `shell:startup`).

---

*Want a visual version? Paste this file into any Markdown editor, Obsidian, or a canvas tool - the tables and steps map cleanly to cards.*
