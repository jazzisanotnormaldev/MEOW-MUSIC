import { execFileSync } from 'node:child_process'
import {
  closeSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import 'dotenv/config'
import { cooldown } from '@slipher/cooldown'
import { Aqua, type Player, type Track } from 'aqualink'
import {
  Client,
  type Container,
  definePlugins,
  LimitedMemoryAdapter,
  type ParseClient,
  type ParseLocales
} from 'seyfert'
import { startAdminApi } from './src/adminApi.ts'
import {
  cleanupAllKaraokeSessions,
  syncKaraokeSessionTrack
} from './src/commands/karaoke.ts'
import {
  reconnectAllTwentyFourSevenPlayers,
  registerVoiceManager
} from './src/events/voiceStateUpdate.ts'
import type English from './src/languages/en.ts'
import { middlewares } from './src/middlewares/middlewares.ts'
import { SOCKET_CLOSE_LOG_WINDOW_MS, state } from './src/shared/botState.ts'
import {
  clearGaplessPreload,
  type PreloadPlayer,
  preloadTrackResource,
  scheduleGaplessPreload
} from './src/shared/gaplessPreload.ts'
import { APP_VERSION } from './src/shared/constants.ts'
import type {
  AquaClientLike,
  EditableMessageLike,
  UserLike
} from './src/shared/helperTypes.ts'
import {
  createNowPlayingEmbed,
  refreshNowPlaying,
  truncateText
} from './src/shared/nowPlaying.ts'
import { notifyNowPlayingRequester } from './src/shared/nowPlayingNotify.ts'
import {
  flushNowPlayingPointers,
  forgetNowPlayingPointer,
  loadNowPlayingPointers,
  purgeStaleNowPlayingMessages,
  rememberedCardChannel,
  rememberedCardPointer,
  rememberNowPlayingPointer,
  retireSupersededCard
} from './src/shared/nowPlayingPointer.ts'
import {
  autoplayCandidatePool,
  isOfficialAudioTrack,
  pickOfficialAudioMatch,
  resolveWithFallback,
  songKeyOf
} from './src/shared/playback.ts'
import {
  clearAutoplaySuppression,
  clearAutoResumeSuppression,
  isAutoplaySuppressed,
  isAutoResumeSuppressed,
  suppressAutoplay
} from './src/shared/playbackIntent.ts'
import {
  clearPlaybackStopped,
  clearStaleSaveLock,
  hasRestoreFinished,
  isPlaybackStopped,
  resumeSavedPlayback,
  savePlaybackNow,
  stopPlaybackAutoSave
} from './src/shared/playbackPersistence.ts'
import {
  armPlaybackRecovery,
  consumeSupervisorResume,
  getRememberedPlaybackPosition,
  markSupervisorResume,
  PLAYBACK_SUPERVISOR_INTERVAL,
  resetResumeState,
  resumeGuildPlayback,
  trackKeyOf,
  tryConsumeLastTrackResume
} from './src/shared/playbackSupervisor.ts'
import { rememberPlayer } from './src/shared/player.ts'
import {
  applyRadioPrefs,
  getRadioPrefs,
  pickNextRadioSeed,
  radioTrackArtistKey
} from './src/shared/smartRadio.ts'
import { resolveSpotifyTrack } from './src/shared/spotifyMatch.ts'
import { extractYouTubeId } from './src/shared/utils.ts'
import { closeDatabase, initDatabase } from './src/utils/db.ts'
import {
  flushDatabaseUpdates,
  get247ChannelIds,
  isAutoplayEnabled,
  isTwentyFourSevenEnabled
} from './src/utils/db_helper.ts'

const plugins = definePlugins(cooldown())

const VOICE_STATUS_LENGTH = 30
const VOICE_STATUS_THROTTLE = 5000
const RESUMED_NOW_PLAYING_RESTORE_DELAY = 1500
const NOW_PLAYING_DEDUPE_WINDOW_MS = 2500

const {
  NODE_HOST,
  NODE_PASSWORD,
  NODE_NAME,
  NODE_PORT,
  NODE_SECURE,
  AQUALINK_TRACE,
  NODELINK_TRACE,
  id
} = process.env

const TRACE_ENABLED = (NODELINK_TRACE ?? AQUALINK_TRACE) === 'true'

if (!id) {
  console.error('Bot token (id) is not defined in environment variables.')
  process.exit(1)
}

const INSTANCE_LOCK_PATH = join(tmpdir(), `meow-music-${id}.lock`)
const INSTANCE_LOCK_HEARTBEAT_MS = 20_000

let instanceSocketServer: Server | null = null
let requestShutdown: (() => void) | null = null

const INSTANCE_PORT = 41_000 + (Number(String(id).slice(-4)) % 1_000 || 999)

console.log(`[Boot] pid=${process.pid} instancePort=${INSTANCE_PORT}`)

type PortOwner = { pid: number; image: string; commandLine: string }

const findPortOwner = (port: number): PortOwner | null => {
  try {
    const pid = (() => {
      if (process.platform === 'win32') {
        const netstat = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
          encoding: 'utf8',
          timeout: 5_000,
          windowsHide: true
        })
        const line = netstat
          .split(/\r?\n/)
          .find(
            (entry) =>
              entry.includes(`:${port}`) &&
              /LISTENING/i.test(entry) &&
              entry.trim().startsWith('TCP')
          )
        return line?.trim().split(/\s+/).pop()
      }
      const lsof = execFileSync(
        'lsof',
        ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'],
        { encoding: 'utf8', timeout: 5_000 }
      )
      return lsof.split('\n')[1]?.trim().split(/\s+/)[1]
    })()

    if (!pid || !/^\d+$/.test(pid) || pid === '0') return null
    const pidNumber = Number(pid)

    let image = ''
    let commandLine = ''

    if (process.platform === 'win32') {
      try {
        const list = execFileSync(
          'tasklist',
          ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
          { encoding: 'utf8', timeout: 5_000, windowsHide: true }
        ).trim()
        image = list.split(',')[0]?.replace(/"/g, '') ?? ''
      } catch {}
      try {
        commandLine = execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`
          ],
          { encoding: 'utf8', timeout: 8_000, windowsHide: true }
        ).trim()
      } catch {}
    } else {
      try {
        commandLine = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
          .split('\0')
          .join(' ')
          .trim()
      } catch {}
    }

    return { pid: pidNumber, image, commandLine }
  } catch {
    return null
  }
}

const looksLikeOurBot = (owner: PortOwner): boolean => {
  const text = `${owner.image} ${owner.commandLine}`.toLowerCase()
  if (!text.includes('node')) return false
  return (
    text.includes('index.ts') || text.includes('meow') || text.includes('tsx')
  )
}

const bindInstancePort = (
  port: number
): Promise<{ ok: true; server: Server } | { ok: false; code?: string }> =>
  new Promise((resolve) => {
    const server = createServer((socket) => {
      socket.setEncoding('utf8')
      socket.on('error', () => {})
      socket.once('data', (chunk) => {
        const command = String(chunk).trim().toLowerCase()
        if (command === 'restart' || command === 'shutdown') {
          socket.end('ok\n')
          requestShutdown?.()
          return
        }
        socket.end(command === 'ping' ? 'pong\n' : 'unknown\n')
      })
    })
    server.once('error', (error: NodeJS.ErrnoException) =>
      resolve({ ok: false, code: error.code })
    )
    server.listen(port, '127.0.0.1', () => resolve({ ok: true, server }))
  })

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const acquireSocketLock = async (): Promise<boolean> => {
  if (process.env.ALLOW_MULTI_INSTANCE === 'true') {
    console.warn(
      '[Lock] ALLOW_MULTI_INSTANCE=true — running without the instance mutex. ' +
        'Two copies will fight over every guild.'
    )
    return true
  }

  const first = await bindInstancePort(INSTANCE_PORT)
  if (first.ok) {
    instanceSocketServer = first.server
    return true
  }

  if (first.code !== 'EADDRINUSE') {
    console.warn(
      `[Lock] Could not bind 127.0.0.1:${INSTANCE_PORT} (${first.code}). Continuing without the instance mutex.`
    )
    return true
  }

  const owner = findPortOwner(INSTANCE_PORT)
  const ownerText = owner
    ? `PID ${owner.pid}${owner.image ? ` (${owner.image})` : ''}`
    : 'an unknown process'

  if (owner && owner.pid !== process.pid && looksLikeOurBot(owner)) {
    console.warn(
      `[Lock] Found a leftover MEOW MUSIC copy (${ownerText}) still running. ` +
        'Stopping it so this instance can take over.'
    )
    try {
      process.kill(owner.pid)
    } catch (error) {
      console.warn(
        `[Lock] Could not stop PID ${owner.pid}: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    for (let i = 0; i < 24; i++) {
      await sleep(250)
      const retry = await bindInstancePort(INSTANCE_PORT)
      if (retry.ok) {
        instanceSocketServer = retry.server
        console.warn('[Lock] Leftover copy stopped; instance port acquired.')
        return true
      }
    }
  }

  console.error(
    `\n[FATAL] Another MEOW MUSIC instance is already running on this machine.\n` +
      `  Port 127.0.0.1:${INSTANCE_PORT} is held by: ${ownerText}\n` +
      "Two copies of the bot destroy each other's voice players continuously, so music stops in every server.\n\n" +
      `Stop ${ownerText} and start this instance again:\n` +
      `  PowerShell: Stop-Process -Id ${owner?.pid ?? '<pid>'} -Force\n` +
      `  netstat -ano | findstr :${INSTANCE_PORT}\n`
  )
  return false
}

const INSTANCE_LOCK_STALE_MS = 75_000

const isLockStale = (): boolean => {
  try {
    const { mtimeMs } = statSync(INSTANCE_LOCK_PATH)
    return Date.now() - mtimeMs > INSTANCE_LOCK_STALE_MS
  } catch {
    return true
  }
}

const takeLock = (): boolean => {
  try {
    const fd = openSync(INSTANCE_LOCK_PATH, 'w')
    writeFileSync(fd, String(process.pid))
    closeSync(fd)
    return true
  } catch {
    return false
  }
}

const acquireInstanceLock = (): boolean => {
  try {
    const fd = openSync(INSTANCE_LOCK_PATH, 'wx')
    writeFileSync(fd, String(process.pid))
    closeSync(fd)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      console.error('Failed to create instance lock:', error)
      return false
    }
  }

  try {
    const pid = Number(readFileSync(INSTANCE_LOCK_PATH, 'utf8').trim())
    const pidAlive =
      Number.isFinite(pid) && pid > 0 && pid !== process.pid
        ? (() => {
            try {
              process.kill(pid, 0)
              return true
            } catch (killError) {
              return (killError as NodeJS.ErrnoException).code === 'EPERM'
            }
          })()
        : false

    if (pidAlive && !isLockStale()) {
      console.error(
        `Another MEOW MUSIC instance is already running (PID ${pid}). Stop it before starting a new one.`
      )
      return false
    }

    if (pidAlive) {
      console.warn(
        `[Lock] Reclaiming stale instance lock from PID ${pid} (no heartbeat).`
      )
    }
  } catch {}

  return takeLock()
}

if (!acquireInstanceLock()) process.exit(1)

const instanceLockHeartbeat = setInterval(() => {
  try {
    const now = new Date()
    utimesSync(INSTANCE_LOCK_PATH, now, now)
  } catch {}
}, INSTANCE_LOCK_HEARTBEAT_MS)
instanceLockHeartbeat.unref?.()

const releaseInstanceLock = () => {
  clearInterval(instanceLockHeartbeat)
  try {
    instanceSocketServer?.close()
    instanceSocketServer = null
  } catch {}
  try {
    unlinkSync(INSTANCE_LOCK_PATH)
  } catch {}
}
process.once('exit', releaseInstanceLock)

const client = new Client({
  plugins,
  onShardDisconnect({ shardId, code, reason }) {
    client.logger.warn(`Shard ${shardId} disconnected: ${code} — ${reason}`)
    if (code === 4004 || code === 4006 || code === 4014) {
      client.logger.error(
        `[Gateway] Session invalidated (${code}). If the bot is also running on another machine with the same token, stop one of them — duplicate sessions make voice connections drop in every guild.`
      )
    }
  },
  onShardReconnect({ shardId }) {
    client.logger.info(`Shard ${shardId} reconnected`)
    try {
      reconnectAllTwentyFourSevenPlayers(client as any)
    } catch (err) {
      client.logger.warn(
        `Failed to reconnect 24/7 players after shard ${shardId} reconnected: ${err}`
      )
    }
  }
})

const aqua = new Aqua(
  client,
  [
    {
      host: NODE_HOST as string,
      auth: NODE_PASSWORD as string,
      ssl: NODE_SECURE === 'true',
      port: NODE_PORT as string,
      name: NODE_NAME as string,
      timeout: 45_000
    } as ConstructorParameters<typeof Aqua>[1][number] & { timeout: number }
  ],
  {
    defaultSearchPlatform: 'ytsearch',
    restVersion: 'v4',
    shouldDeleteMessage: true,
    infiniteReconnects: true,
    autoResume: true,
    resumeTimeout: 120,
    maxQueueSave: 50,
    maxTracksRestore: 50,
    autoRegionMigrate: false,
    loadBalancer: 'random',
    useHttp2: false,
    leaveOnEnd: false,
    debugTrace: TRACE_ENABLED,
    traceMaxEntries: 5000,
    brokenPlayerStorePath: join(process.cwd(), 'MeowMusicBrokenPlayers.jsonl')
  } as ConstructorParameters<typeof Aqua>[2] & {
    resumeTimeout: number
    maxQueueSave: number
    maxTracksRestore: number
  }
)

Object.assign(client, { aqua })

const getTrackKey = (track: Track | null | undefined) => {
  if (!track) return ''

  const uri = track.info?.uri || track.uri || ''
  const identifier = track.info?.identifier || track.identifier || ''
  const title = track.info?.title || track.title || ''
  const author = track.info?.author || track.author || ''

  return [uri, identifier, title, author].filter(Boolean).join('|')
}

const getPlayerTextChannelId = (player: Player) =>
  player.textChannel ||
  player._lastTextChannel ||
  (player.nowPlayingMessage as EditableMessageLike | null)?.channelId ||
  rememberedCardChannel(player.guildId) ||
  get247ChannelIds(player.guildId)?.textChannelId ||
  null

const fetchRememberedCard = async (
  player: Player,
  channelId: string
): Promise<EditableMessageLike | null> => {
  const remembered = rememberedCardPointer(player.guildId)
  if (!remembered || remembered.channelId !== channelId) return null
  if (typeof client.messages.fetch !== 'function') return null
  const fetched = await client.messages
    .fetch(remembered.messageId, channelId)
    .catch(() => null)
  return (fetched as unknown as EditableMessageLike | null) ?? null
}

const writeNowPlayingCard = async (
  channelId: string,
  messageOptions: { components: Container[]; flags: number }
): Promise<EditableMessageLike | null> => {
  try {
    const sent = await client.messages.write(channelId, messageOptions)
    return (sent as EditableMessageLike | null) ?? null
  } catch (error) {
    client.logger.warn(
      `[NowPlaying] Could not post the card in ${channelId}: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    return null
  }
}

const shouldLogSocketClose = (guildId: string, code: unknown) => {
  const key = `${guildId}:${String(code ?? 'unknown')}`
  const now = Date.now()
  const lastLog = state.socketCloseLogs.get(key) ?? 0
  if (now - lastLog < SOCKET_CLOSE_LOG_WINDOW_MS) return false
  state.socketCloseLogs.set(key, now)
  return true
}

const autoplayInFlight = new Set<string>()

const AUTOPLAY_PLAYED_MEMORY = 100
const autoplayPlayedSongs = new Map<string, string[]>()

const noteAutoplaySong = (guildId: string, key: string) => {
  if (!key) return
  const list = autoplayPlayedSongs.get(guildId) ?? []
  if (list.includes(key)) return
  list.push(key)
  while (list.length > AUTOPLAY_PLAYED_MEMORY) list.shift()
  autoplayPlayedSongs.set(guildId, list)
}

const noteAutoplaySeed = (guildId: string, track: unknown) => {
  noteAutoplaySong(guildId, songKeyOf(track))
}

const AUTOPLAY_PICK_SPREAD = 10
const randomFromTop = <T>(pool: T[]): T | null => {
  if (!pool.length) return null
  const spread = Math.min(pool.length, AUTOPLAY_PICK_SPREAD)
  return pool[Math.floor(Math.random() * spread)] as T
}

const patchAutoplayTrackPicker = (player: Player) => {
  const proto = Object.getPrototypeOf(player) as {
    _getAutoplayTrack?: (
      sourceName: string,
      identifier: string,
      uri: string,
      requester: unknown
    ) => Promise<Track | null>
    __meowAutoplayPickerPatched?: boolean
  } | null
  if (!proto || proto.__meowAutoplayPickerPatched) return
  const original = proto._getAutoplayTrack
  proto.__meowAutoplayPickerPatched = true
  if (typeof original !== 'function') {
    console.warn(
      '[Autoplay] Aqualink _getAutoplayTrack not found; native picker kept.'
    )
    return
  }
  console.log('[Autoplay] picker patched (MV-filtered, official-audio-first).')

  const resolveTracks = async (
    self: Player,
    query: string,
    source: string,
    requester: unknown
  ): Promise<Track[]> => {
    const res = (await (
      self.aqua as unknown as AquaClientLike<Track>['aqua']
    ).resolve({
      query,
      source,
      requester: requester as UserLike
    })) as { tracks?: Track[]; loadType?: string }
    const loadType = String(res?.loadType || '').toUpperCase()
    if (loadType === 'LOAD_FAILED' || loadType === 'NO_MATCHES') return []
    return Array.isArray(res?.tracks) ? res.tracks : []
  }

  const logPick = (self: Player, track: Track) => {
    console.log(
      `[Autoplay] guild=${self.guildId} picked "${track.info?.title ?? '?'}" by "${track.info?.author ?? '?'}" uri=${track.info?.uri ?? '?'}`
    )
  }

  const verifyOfficialAudio = async (
    self: Player,
    picked: Track,
    requester: unknown
  ): Promise<Track | null> => {
    const query = [picked.info?.title, picked.info?.author]
      .filter(Boolean)
      .join(' ')
      .trim()
    if (!query) return null
    const found = await resolveTracks(self, query, 'ytsearch', requester)
    const match = pickOfficialAudioMatch(found, picked, query)
    if (match) return match
    const reinforced = await resolveTracks(
      self,
      `${query} official audio`,
      'ytsearch',
      requester
    )
    return reinforced.length
      ? pickOfficialAudioMatch(reinforced, picked, query)
      : null
  }

  proto._getAutoplayTrack = async function (
    this: Player,
    sourceName: string,
    identifier: string,
    uri: string,
    requester: unknown
  ): Promise<Track | null> {
    if (!prePickingAutoplay) {
      const guildId = String(this.guildId)
      const stash = autoplayPrePick.get(guildId)
      if (stash) {
        autoplayPrePick.delete(guildId)
        const currentKey = state.nowPlayingLastStart.get(guildId)?.trackKey
        if (
          Date.now() - stash.at < AUTOPLAY_PREPICK_MAX_AGE_MS &&
          (!currentKey || !stash.forTrackKey || stash.forTrackKey === currentKey)
        ) {
          console.log(
            `[Autoplay] guild=${guildId} using pre-picked "${stash.track.info?.title ?? '?'}"`
          )
          return stash.track
        }
      }
    }
    try {
      if (sourceName === 'youtube' || sourceName === 'ytmusic') {
        let rdIdentifier = identifier
        const radioSeed = pickNextRadioSeed(String(this.guildId))
        if (radioSeed) {
          const fromUri = extractYouTubeId(radioSeed.uri)
          if (fromUri) {
            rdIdentifier = fromUri
          } else {
            const seedQuery = [radioSeed.title, radioSeed.author]
              .filter(Boolean)
              .join(' ')
              .trim()
            if (seedQuery) {
              const found = await resolveTracks(
                this,
                seedQuery,
                'ytsearch',
                requester
              )
              const foundId = found[0]?.info?.identifier
              if (foundId) rdIdentifier = foundId
            }
          }
        }
        const rdQuery = `https://www.youtube.com/watch?v=${rdIdentifier}&list=RD${rdIdentifier}`
        if (radioSeed) {
          console.log(
            `[Autoplay] guild=${this.guildId} radio seed "${radioSeed.title}" by "${radioSeed.author}" -> RD${rdIdentifier}`
          )
        }
        const playedSongs = autoplayPlayedSongs.get(String(this.guildId)) ?? []
        const seedKey = songKeyOf(this.previous)
        const pool = applyRadioPrefs(
          autoplayCandidatePool(
            await resolveTracks(this, rdQuery, 'ytsearch', requester),
            playedSongs,
            seedKey
          ),
          getRadioPrefs(String(this.guildId)),
          { avoidArtistKey: radioTrackArtistKey(this.previous) }
        )
        const picked = randomFromTop(pool)
        if (!picked) return null
        const chosen = isOfficialAudioTrack(picked)
          ? picked
          : ((await verifyOfficialAudio(this, picked, requester)) ?? picked)
        logPick(this, chosen)
        return chosen
      }

      if (sourceName === 'spotify') {
        const seed = this.autoplaySeed
        if (!seed?.trackId) return null
        const tracks = await resolveTracks(
          this,
          `seed_tracks=${seed.trackId}${seed.artistIds ? `&seed_artists=${seed.artistIds}` : ''}`,
          'spsearch',
          requester
        )
        if (!tracks.length) return null
        const pool = applyRadioPrefs(
          autoplayCandidatePool(
            tracks,
            autoplayPlayedSongs.get(String(this.guildId)) ?? [],
            songKeyOf(this.previous)
          ),
          getRadioPrefs(String(this.guildId)),
          { avoidArtistKey: radioTrackArtistKey(this.previous) }
        )
        if (!pool.length) return null
        const shuffled = [...pool]
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1))
          ;[shuffled[i], shuffled[j]] = [
            shuffled[j] as Track,
            shuffled[i] as Track
          ]
        }
        for (const candidate of shuffled.slice(0, 5)) {
          const matched = await resolveSpotifyTrack({
            aqua: this.aqua as unknown as AquaClientLike<Track>['aqua'],
            track: candidate,
            requester: requester as UserLike
          })
          if (matched) {
            const matchedTrack = matched as unknown as Track
            const chosen = isOfficialAudioTrack(matchedTrack)
              ? matchedTrack
              : ((await verifyOfficialAudio(this, matchedTrack, requester)) ??
                matchedTrack)
            logPick(this, chosen)
            return chosen
          }
        }
        return null
      }
    } catch (error) {
      console.warn(
        '[Autoplay] picker failed, falling back to native pick:',
        error instanceof Error ? error.message : error
      )
    }
    return original.call(this, sourceName, identifier, uri, requester)
  }
}

const AUTOPLAY_PREPICK_LEAD_MS = 30_000
const AUTOPLAY_PREPICK_MAX_AGE_MS = 180_000
const autoplayPrePick = new Map<
  string,
  { track: Track; forTrackKey: string; at: number }
>()
const autoplayPrePickTimers = new Map<string, ReturnType<typeof setTimeout>>()
let prePickingAutoplay = false

const clearAutoplayPrePick = (guildId: string) => {
  const timer = autoplayPrePickTimers.get(guildId)
  if (timer) clearTimeout(timer)
  autoplayPrePickTimers.delete(guildId)
  autoplayPrePick.delete(guildId)
}

const scheduleAutoplayPrePick = (
  player: Player,
  track: Track | null | undefined
) => {
  const guildId = String(player?.guildId ?? '')
  clearAutoplayPrePick(guildId)
  if (!guildId || player.destroyed || player.paused) return
  if (!player.isAutoplayEnabled || !isAutoplayEnabled(guildId)) return
  if (isAutoplaySuppressed(guildId)) return
  const length = Number(
    (player as unknown as { endTime?: number }).endTime ||
      track?.info?.length ||
      0
  )
  if (!(length > 0) || track?.info?.isStream) return
  const forTrackKey = getTrackKey(track as never)
  const delay = Math.max(
    5_000,
    length - Number(player.position ?? 0) - AUTOPLAY_PREPICK_LEAD_MS
  )
  const timer = setTimeout(() => {
    autoplayPrePickTimers.delete(guildId)
    void (async () => {
      try {
        if (player.destroyed || player.paused) return
        if ((player.queue?.size ?? 0) > 0) return
        if (!player.isAutoplayEnabled) return
        const currentKey = state.nowPlayingLastStart.get(guildId)?.trackKey
        if (forTrackKey && currentKey && currentKey !== forTrackKey) return
        const picker = (
          player as unknown as {
            _getAutoplayTrack?: (
              sourceName: string,
              identifier: string,
              uri: string,
              requester: unknown
            ) => Promise<Track | null>
          }
        )._getAutoplayTrack
        if (typeof picker !== 'function') return
        prePickingAutoplay = true
        let picked: Track | null = null
        try {
          picked = await picker.call(
            player,
            track?.info?.sourceName ?? 'youtube',
            track?.info?.identifier ?? '',
            track?.info?.uri ?? '',
            (track as { requester?: unknown } | null)?.requester ?? null
          )
        } finally {
          prePickingAutoplay = false
        }
        if (!picked || player.destroyed) return
        autoplayPrePick.set(guildId, {
          track: picked,
          forTrackKey,
          at: Date.now()
        })
        await preloadTrackResource(
          player as unknown as PreloadPlayer,
          picked as never,
          (message) => client.logger.info(message)
        )
      } catch (error) {
        client.logger.warn(`[Autoplay] pre-pick failed: ${String(error)}`)
      }
    })()
  }, delay)
  timer.unref?.()
  autoplayPrePickTimers.set(guildId, timer)
}

const maybeNodeLinkAutoplay = async (player: Player) => {  const guildId = player?.guildId
  if (!guildId || !player || player.destroyed || !player.connected) return
  if (!isAutoplayEnabled(guildId)) return
  if (isAutoplaySuppressed(guildId)) return
  if (isAutoResumeSuppressed(guildId)) return
  if (player.queue?.size) return
  if (autoplayInFlight.has(guildId)) return

  autoplayInFlight.add(guildId)
  try {
    const lastTrack =
      (state.lastTracks.get(guildId) as Track | undefined) ||
      (player.previous as Track | null | undefined)
    const info = lastTrack?.info
    let rdQuery =
      (info?.sourceName === 'youtube' || info?.sourceName === 'ytmusic') &&
      info?.identifier
        ? `https://www.youtube.com/watch?v=${info.identifier}&list=RD${info.identifier}`
        : null

    const radioSeed = pickNextRadioSeed(String(guildId))
    if (radioSeed) {
      let seedId = extractYouTubeId(radioSeed.uri)
      if (!seedId) {
        const seedQueryText = [radioSeed.title, radioSeed.author]
          .filter(Boolean)
          .join(' ')
          .trim()
        if (seedQueryText) {
          const found = await resolveWithFallback({
            client: client as unknown as AquaClientLike,
            query: seedQueryText,
            requester: ((lastTrack as { requester?: UserLike } | undefined)
              ?.requester as UserLike | undefined) ?? { id: 'autoplay' },
            source: 'ytsearch',
            timeoutMs: 8000,
            totalTimeoutMs: 8000
          }).catch(() => null)
          const first = (Array.isArray(found?.tracks) ? found.tracks : [])[0] as
            | Track
            | undefined
          seedId = first?.info?.identifier ?? null
        }
      }
      if (seedId) {
        rdQuery = `https://www.youtube.com/watch?v=${seedId}&list=RD${seedId}`
        console.log(
          `[Autoplay] guild=${guildId} fallback radio seed "${radioSeed.title}" by "${radioSeed.author}" -> RD${seedId}`
        )
      }
    }
    const query =
      rdQuery || [info?.title, info?.author].filter(Boolean).join(' ').trim()

    if (!query) return

    const requester = ((lastTrack as { requester?: UserLike } | undefined)
      ?.requester as UserLike | undefined) ?? { id: 'autoplay' }

    const result = await resolveWithFallback({
      client: client as unknown as AquaClientLike,
      query,
      requester,
      ...(rdQuery ? {} : { source: 'ytsearch' }),
      timeoutMs: 8000,
      totalTimeoutMs: 12000
    })
    const tracks = (
      Array.isArray(result.tracks) ? result.tracks : []
    ) as Track[]

    if (
      player.destroyed ||
      isAutoplaySuppressed(guildId) ||
      isAutoResumeSuppressed(guildId)
    ) {
      return
    }

    const played = autoplayPlayedSongs.get(guildId) ?? []
    const pool = applyRadioPrefs(
      autoplayCandidatePool(tracks, played, songKeyOf(lastTrack)),
      getRadioPrefs(guildId),
      { avoidArtistKey: radioTrackArtistKey(lastTrack) }
    )
    const next = randomFromTop(pool)

    if (!next) {
      console.warn(
        `[Autoplay] guild=${guildId} no new song found (already played ${
          played.length
        }), not repeating.`
      )
      return
    }

    let chosen = next
    if (!isOfficialAudioTrack(next)) {
      try {
        const verifyQuery = [next.info?.title, next.info?.author]
          .filter(Boolean)
          .join(' ')
          .trim()
        if (verifyQuery) {
          const found = await resolveWithFallback({
            client: client as unknown as AquaClientLike,
            query: verifyQuery,
            requester,
            source: 'ytsearch',
            timeoutMs: 8000,
            totalTimeoutMs: 8000
          })
          const candidates = (
            Array.isArray(found.tracks) ? found.tracks : []
          ) as Track[]
          chosen = pickOfficialAudioMatch(candidates, next, verifyQuery) ?? next
          if (chosen === next) {
            const reinforced = await resolveWithFallback({
              client: client as unknown as AquaClientLike,
              query: `${verifyQuery} official audio`,
              requester,
              source: 'ytsearch',
              timeoutMs: 8000,
              totalTimeoutMs: 8000
            })
            const reinforcedCandidates = (
              Array.isArray(reinforced.tracks) ? reinforced.tracks : []
            ) as Track[]
            chosen =
              pickOfficialAudioMatch(reinforcedCandidates, next, verifyQuery) ??
              next
          }
        }
      } catch {}
      if (
        player.destroyed ||
        isAutoplaySuppressed(guildId) ||
        isAutoResumeSuppressed(guildId)
      ) {
        return
      }
    }

    console.log(
      `[Autoplay] guild=${guildId} fallback picked "${chosen.info?.title ?? '?'}" by "${chosen.info?.author ?? '?'}" uri=${chosen.info?.uri ?? '?'}`
    )
    player.queue?.add?.(chosen)
    await player.play?.()
  } catch (error) {
    console.error('[Autoplay] Failed to queue next track:', error)
  } finally {
    autoplayInFlight.delete(guildId)
  }
}

const cleanupPlayer = (
  player: Player,
  reason?: 'queueEnd' | 'playerDestroy'
) => {
  const is247 = isTwentyFourSevenEnabled(player.guildId)
  const isQueueEnd = reason === 'queueEnd'


  if (is247 && isQueueEnd) {
    state.nowPlayingInflight.delete(player.guildId)
    return
  }

  const voiceChannel = player.voiceChannel || player._lastVoiceChannel
  if (voiceChannel)
    client.channels.setVoiceStatus(voiceChannel, null).catch(() => {})
  state.voiceStatusUpdates.delete(player.guildId)
  state.nowPlayingInflight.delete(player.guildId)
  state.nowPlayingLastStart.delete(player.guildId)
}

let shutdownStarted = false

const shutdown = async () => {
  if (shutdownStarted) return
  shutdownStarted = true

  if (state.presenceInterval) {
    clearInterval(state.presenceInterval)
    state.presenceInterval = null
  }
  stopPlaybackAutoSave()
  await savePlaybackNow(aqua).catch((e) => console.log(e))
  await flushNowPlayingPointers().catch((e) => console.log(e))
  await cleanupAllKaraokeSessions().catch((e) => console.log(e))
  await flushDatabaseUpdates().catch((e) =>
    console.error('Failed to flush pending database updates:', e)
  )
  closeDatabase()
  releaseInstanceLock()
  process.exit(0)
}

requestShutdown = () => {
  console.log('[Shutdown] Restart requested over the instance port.')
  void shutdown()
}

client.setServices({
  langs: { default: 'en' },
  middlewares,
  cache: {
    disabledCache: {
      bans: true,
      emojis: true,
      stickers: true,
      roles: true,
      presences: true,
      stageInstances: true
    },
    adapter: new LimitedMemoryAdapter({
      message: { expire: 300_000, limit: 10 },
      voice_state: { expire: 600_000, limit: 5000 },
      member: { expire: 900_000, limit: 10000 },
      channel: { expire: 1_800_000, limit: 5000 },
      user: { expire: 3_600_000, limit: 5000 },
      overwrite: { expire: 3_600_000, limit: 2000 }
    })
  }
})

aqua.on('lyricsFound', (_player, track, payload) => {
  const lyrics = (payload as { lyrics?: unknown[] }).lyrics
  console.log(
    `Lyrics found for ${track.info?.title || track.title}: ${lyrics?.length} lines`
  )
})

aqua.on('lyricsNotFound', (_player, track) => {
  console.log(`Lyrics not found for ${track.info?.title || track.title}`)
})

aqua.on(
  'trackStart',
  async (
    player: Player,
    track: Track | null | undefined,
    payload?: { resumed?: boolean }
  ) => {
    const activeTrack = (player.current as Track | null | undefined) || track
    if (!activeTrack) return
    state.lastTracks.set(player.guildId, activeTrack)
    noteAutoplaySeed(player.guildId, activeTrack)
    patchAutoplayTrackPicker(player)
    rememberPlayer(player.guildId, player as never)
    clearPlaybackStopped(player.guildId)
    abnormalEndFlagByGuild.delete(String(player.guildId))
    tracePlayerCalls(player)
    if (!consumeSupervisorResume(String(player.guildId))) {
      resetResumeState(String(player.guildId), trackKeyOf(activeTrack as never))
    }
    if (!isAutoplaySuppressed(String(player.guildId))) {
      clearAutoResumeSuppression(String(player.guildId))
    }

    try {
      const savedAutoplay = isAutoplaySuppressed(String(player.guildId))
        ? false
        : isAutoplayEnabled(player.guildId)
      if (player.isAutoplayEnabled !== savedAutoplay) {
        player.setAutoplay(savedAutoplay)
      }
    } catch {}

    const trackKey = getTrackKey(activeTrack)
    const lastStart = state.nowPlayingLastStart.get(player.guildId)
    const now = Date.now()
    if (
      trackKey &&
      lastStart?.trackKey === trackKey &&
      now - lastStart.at < NOW_PLAYING_DEDUPE_WINDOW_MS
    ) {
      return
    }

    const existingInflight = state.nowPlayingInflight.get(player.guildId)
    if (existingInflight) {
      await existingInflight.catch(() => null)

      const lastAfterWait = state.nowPlayingLastStart.get(player.guildId)
      if (
        trackKey &&
        lastAfterWait?.trackKey === trackKey &&
        Date.now() - lastAfterWait.at < NOW_PLAYING_DEDUPE_WINDOW_MS
      ) {
        return
      }
    }

    const handleTrackStart = async () => {
      scheduleGaplessPreload(
        player as unknown as PreloadPlayer,
        activeTrack,
        (message) => client.logger.info(message)
      )
      scheduleAutoplayPrePick(player, activeTrack)
      state.nowPlayingLastStart.set(player.guildId, {
        trackKey,
        at: Date.now()
      })

      void syncKaraokeSessionTrack(player.guildId, activeTrack, player).catch(
        () => {}
      )

      if (payload?.resumed && !player.nowPlayingMessage) {
        await new Promise((resolve) =>
          setTimeout(resolve, RESUMED_NOW_PLAYING_RESTORE_DELAY)
        )
      }

      let msg = player.nowPlayingMessage as
        | (EditableMessageLike & { delete?: () => Promise<unknown> })
        | null
      const textChannelId = getPlayerTextChannelId(player)

      if (!textChannelId) {
        client.logger.warn(
          `[NowPlaying] guild=${player.guildId} track started but no text channel is known; card skipped.`
        )
        return
      }
      if (!player.textChannel) player.textChannel = textChannelId

      if (!msg?.id) {
        const remembered = await fetchRememberedCard(player, textChannelId)
        if (remembered) {
          msg = remembered as typeof msg
          player.nowPlayingMessage = remembered
        }
      }

      const embed: Container = createNowPlayingEmbed(
        player,
        activeTrack,
        client
      )
      const messageOptions = { components: [embed], flags: 4096 | 32768 }

      const tryEditNowPlaying = async () => {
        if (!msg?.id) return null
        return (
          (msg.edit
            ? await msg.edit(messageOptions).catch(() => null)
            : await client.messages
                .edit(msg.id, textChannelId, messageOptions)
                .catch(() => null)) || null
        )
      }

      if (msg?.id) {
        const edited = await tryEditNowPlaying()
        if (edited) {
          player.nowPlayingMessage = edited
          await retireSupersededCard(
            client as unknown as Parameters<typeof retireSupersededCard>[0],
            player.guildId,
            (edited as { id?: string }).id
          ).catch(() => null)
          rememberNowPlayingPointer(
            player.guildId,
            (edited as { id?: string }).id,
            textChannelId
          )
        } else {
          player.nowPlayingMessage = null
          const staleId = msg.id
          const newMsg = await writeNowPlayingCard(
            textChannelId,
            messageOptions
          )
          if (newMsg) {
            player.nowPlayingMessage = newMsg
            const retiredId = await retireSupersededCard(
              client as unknown as Parameters<typeof retireSupersededCard>[0],
              player.guildId,
              (newMsg as { id?: string }).id
            ).catch(() => null)
            if (retiredId !== staleId) {
              try {
                if (typeof msg.delete === 'function') await msg.delete()
                else
                  await client.messages
                    .delete(staleId, textChannelId)
                    .catch(() => null)
              } catch {}
            }
            rememberNowPlayingPointer(
              player.guildId,
              (newMsg as { id?: string }).id,
              textChannelId
            )
          }
        }
      } else {
        const newMsg = await writeNowPlayingCard(textChannelId, messageOptions)
        if (newMsg) {
          player.nowPlayingMessage = newMsg
          await retireSupersededCard(
            client as unknown as Parameters<typeof retireSupersededCard>[0],
            player.guildId,
            (newMsg as { id?: string }).id
          ).catch(() => null)
          rememberNowPlayingPointer(
            player.guildId,
            (newMsg as { id?: string }).id,
            textChannelId
          )
        }
      }

      const lastVoiceStatusUpdate =
        state.voiceStatusUpdates.get(player.guildId) ?? 0
      const statusNow = Date.now()
      if (statusNow - lastVoiceStatusUpdate > VOICE_STATUS_THROTTLE) {
        state.voiceStatusUpdates.set(player.guildId, statusNow)
        const title = activeTrack.info?.title || activeTrack.title
        if (title && player.voiceChannel) {
          const status = `🐈 ${truncateText(title, VOICE_STATUS_LENGTH)} - MEOW MUSIC ${APP_VERSION}`
          client.channels
            .setVoiceStatus(player.voiceChannel, status)
            .catch(() => {})
        }
      }

      if (!isAutoplaySuppressed(String(player.guildId))) {
        void notifyNowPlayingRequester(
          {
            guildId: String(player.guildId),
            channelId: textChannelId,
            requesterId: (activeTrack.requester as { id?: string } | undefined)
              ?.id,
            botUserId: client.botId,
            title: activeTrack.info?.title || activeTrack.title,
            trackKey: trackKey ?? '',
            resumed: payload?.resumed === true
          },
          {
            write: async ({ channelId, content, userId }) => {
              const sent = await client.messages.write(channelId, {
                content,
                allowedMentions: { parse: [], users: [userId] }
              } as never)
              const id = (sent as { id?: string } | null)?.id
              return id ? { id } : null
            },
            remove: async (channelId, messageId) =>
              client.messages.delete(messageId, channelId)
          }
        ).catch(() => {})
      }
    }

    const inflight = handleTrackStart().finally(() => {
      const current = state.nowPlayingInflight.get(player.guildId)
      if (current === inflight) {
        state.nowPlayingInflight.delete(player.guildId)
      }
    })

    state.nowPlayingInflight.set(player.guildId, inflight)
    await inflight
  }
)

aqua.on('trackError', async (...args: unknown[]) => {
  const player = args[0] as Player
  const track = args[1] as Track | null | undefined
  const payload = args[2] as { exception?: { message?: string } }
  const textChannelId = getPlayerTextChannelId(player)

  const errorMsg = payload.exception?.message || 'Playback failed'
  const fallbackTrack = (player.current as Track | null | undefined) || track
  const rawTitle =
    fallbackTrack?.info?.title || fallbackTrack?.title || 'Unknown track'
  const title = truncateText(rawTitle, 25)

  if (textChannelId) {
    setTimeout(() => {
      if (player.destroyed || player.playing) return
      void client.messages
        .write(textChannelId, {
          content: `❌ **${title}**: ${truncateText(errorMsg, 50)}`
        })
        .catch(() => {})
    }, 2500).unref?.()
  }

  setTimeout(() => {
    void resumeGuildPlayback(player).catch(() => {})
  }, 1200).unref?.()
  abnormalEndFlagByGuild.set(String(player.guildId), Date.now() + 5_000)
  scheduleLastTrackResume(player, track)
})

aqua.on('trackStuck', (player: Player, track?: Track | null) => {
  const title =
    (track as Track | null | undefined)?.info?.title || 'Unknown track'
  console.warn(
    `[Playback] guild=${player.guildId} track stuck: ${truncateText(title, 40)}`
  )
  setTimeout(() => {
    void resumeGuildPlayback(player).catch(() => {})
  }, 1200).unref?.()
  abnormalEndFlagByGuild.set(String(player.guildId), Date.now() + 5_000)
  scheduleLastTrackResume(player, track)
})

aqua.on('debug', (source: unknown, message?: unknown) => {
  const detail =
    message === undefined
      ? source instanceof Error
        ? source.message
        : String(source)
      : `[${String(source)}] ${
          message instanceof Error ? message.message : String(message)
        }`

  client.logger.debug(`[NodeLink Debug] ${detail}`)
})

aqua.on('error', (sourceOrError: unknown, maybeError?: unknown) => {
  const errStr = String(
    maybeError instanceof Error
      ? maybeError.message
      : sourceOrError instanceof Error
        ? sourceOrError.message
        : maybeError || sourceOrError || ''
  )
  if (errStr.includes('10008')) return
  const err =
    maybeError instanceof Error
      ? maybeError
      : sourceOrError instanceof Error
        ? sourceOrError
        : new Error(errStr || 'Unknown NodeLink error')
  client.logger.warn(`[NodeLink Error] ${err.message}`)
})

let dumpTrace: ((label: string, guildId?: string) => void) | null = null

if (TRACE_ENABLED) {
  dumpTrace = (label: string, guildId?: string) => {
    const raw = aqua.getTrace(300)
    const rows = guildId
      ? raw.filter(
          (x) =>
            x?.data?.guildId === guildId ||
            x?.data?.guild_id === guildId ||
            x?.data?.g === guildId
        )
      : raw
    console.log(
      `[AquaTrace] ${label} entries=${rows.length}\n${rows
        .map((x) => `${x.seq}|${x.at}|${x.event}|${JSON.stringify(x.data)}`)
        .join('\n')}`
    )
  }
}

aqua.on('playerDestroy', (player: Player) => {
  clearGaplessPreload(String(player.guildId))
  clearAutoplayPrePick(String(player.guildId))
  lastTrackEndByGuild.delete(String(player.guildId))
  abnormalEndFlagByGuild.delete(String(player.guildId))
  resetResumeState(String(player.guildId))
  notePlayerDestroyed(player)
  client.logger.warn(
    `[Player] destroyed guild=${player.guildId} connected=${String(
      player.connected
    )} playing=${String(player.playing)}`
  )
  cleanupPlayer(player, 'playerDestroy')
})

const scheduleLastTrackResume = (
  player: Player,
  endedTrack?: Track | null,
  options?: { ignoreAutoplaySetting?: boolean }
) => {
  const guildId = String(player.guildId)
  setTimeout(() => {
    try {
      if (player.destroyed || player.playing || player.current) return
      if (player.paused) return
      if (
        isAutoResumeSuppressed(guildId) ||
        isAutoplaySuppressed(guildId) ||
        isPlaybackStopped(guildId)
      )
        return
      if (!options?.ignoreAutoplaySetting && isAutoplayEnabled(guildId)) return

      const last = (endedTrack ?? state.lastTracks.get(guildId)) as
        | Track
        | undefined
      if (!last || last.info?.isStream) return

      const key = trackKeyOf(last as never)
      if (!key || !tryConsumeLastTrackResume(guildId, key)) return

      markSupervisorResume(guildId)
      const pos = getRememberedPlaybackPosition(guildId)
      client.logger.warn(
        `[Playback] guild=${guildId} resuming last track at ${pos}ms after abnormal end.`
      )
      void player
        .play(last, { startTime: pos })
        .catch((error) =>
          console.error('[Playback] last-track resume failed:', error)
        )
    } catch {}
  }, 1200).unref?.()
}

const lastTrackEndByGuild = new Map<string, number>()
const abnormalEndFlagByGuild = new Map<string, number>()

aqua.on(
  'trackEnd',
  (player: Player, track: Track | null | undefined, reason?: string) => {
    const guildId = String(player.guildId)
    clearGaplessPreload(guildId)
    const now = Date.now()
    const previousEndAt = lastTrackEndByGuild.get(guildId) ?? 0
    lastTrackEndByGuild.set(guildId, now)

    if (now - previousEndAt < 1000) {
      const queue = player.queue as unknown as {
        size: number
        dequeue: () => unknown
        add: (...items: unknown[]) => unknown
      }
      const stashed: unknown[] = []
      while (queue.size > 0) {
        const item = queue.dequeue()
        if (!item) break
        stashed.push(item)
      }
      if (track) player.current = track
      const wasAutoplay = player.isAutoplayEnabled === true
      if (wasAutoplay) player.setAutoplay(false)
      suppressAutoplay(guildId, 30_000)
      client.logger.warn(
        `[Playback] guild=${guildId} duplicate trackEnd suppressed (reason=${
          reason ?? 'unknown'
        }); queue advance held.`
      )
      queueMicrotask(() => {
        clearAutoplaySuppression(guildId)
        if (player.destroyed) return
        if (stashed.length) queue.add(...stashed)
        if (wasAutoplay) player.setAutoplay(true)
      })
      return
    }

    if (
      reason === 'stopped' ||
      reason === 'loadFailed' ||
      reason === 'cleanup'
    ) {
      client.logger.warn(
        `[Playback] guild=${guildId} track ended abnormally (reason=${
          reason ?? 'unknown'
        }, queue=${player.queue?.size ?? 0}).`
      )

      const flagged = (abnormalEndFlagByGuild.get(guildId) ?? 0) > now
      abnormalEndFlagByGuild.delete(guildId)
      if (flagged) {
        const queue = player.queue as unknown as {
          size: number
          dequeue: () => unknown
          add: (...items: unknown[]) => unknown
        }
        const stashed: unknown[] = []
        while (queue.size > 0) {
          const item = queue.dequeue()
          if (!item) break
          stashed.push(item)
        }
        const wasAutoplay = player.isAutoplayEnabled === true
        if (wasAutoplay) player.setAutoplay(false)
        suppressAutoplay(guildId, 30_000)
        client.logger.warn(
          `[Playback] guild=${guildId} abnormal end: holding queue advance, resuming same track.`
        )
        queueMicrotask(() => {
          clearAutoplaySuppression(guildId)
          if (player.destroyed) return
          if (stashed.length) queue.add(...stashed)
          if (wasAutoplay) player.setAutoplay(true)
        })
        scheduleLastTrackResume(player, track, {
          ignoreAutoplaySetting: true
        })
        return
      }

      scheduleLastTrackResume(player, track)
    }
  }
)

aqua.on('queueEnd', (player: Player) => {
  clearGaplessPreload(String(player.guildId))
  cleanupPlayer(player, 'queueEnd')
  void maybeNodeLinkAutoplay(player)
})

const NOW_PLAYING_REFRESH_INTERVAL = 20_000
const CARD_ENSURE_RETRY_MS = 60_000
const cardEnsureAttempts = new Map<string, number>()

const ensureNowPlayingCard = async (player: Player) => {
  const guildId = player.guildId
  const now = Date.now()
  if (now - (cardEnsureAttempts.get(guildId) ?? 0) < CARD_ENSURE_RETRY_MS)
    return
  cardEnsureAttempts.set(guildId, now)

  const textChannelId = getPlayerTextChannelId(player)
  if (!textChannelId) return
  if (!player.textChannel) player.textChannel = textChannelId

  const remembered = await fetchRememberedCard(player, textChannelId)
  if (remembered) {
    player.nowPlayingMessage = remembered
    const refreshed = await refreshNowPlaying(
      player as never,
      client as unknown as Parameters<typeof refreshNowPlaying>[1]
    ).catch(() => false)
    if (refreshed) {
      rememberNowPlayingPointer(
        guildId,
        (remembered as { id?: string }).id,
        textChannelId
      )
      cardEnsureAttempts.delete(guildId)
      return
    }
    player.nowPlayingMessage = null
  }

  const activeTrack = player.current as Track | null | undefined
  if (!activeTrack || player.destroyed || player.nowPlayingMessage) return

  const embed: Container = createNowPlayingEmbed(player, activeTrack, client)
  const newMsg = await writeNowPlayingCard(textChannelId, {
    components: [embed],
    flags: 4096 | 32768
  })
  if (!newMsg || player.destroyed) return

  player.nowPlayingMessage = newMsg
  await retireSupersededCard(
    client as unknown as Parameters<typeof retireSupersededCard>[0],
    guildId,
    (newMsg as { id?: string }).id
  ).catch(() => null)
  rememberNowPlayingPointer(
    guildId,
    (newMsg as { id?: string }).id,
    textChannelId
  )
  cardEnsureAttempts.delete(guildId)
}

const refreshNowPlayingCards = async () => {
  const players = (aqua as unknown as { players?: Map<string, Player> }).players
  if (!players || typeof players.values !== 'function') return

  for (const player of players.values()) {
    if (!player) continue
    if (player.destroyed) {
      cardEnsureAttempts.delete(player.guildId)
      continue
    }
    if (!player.current) continue
    if (!player.nowPlayingMessage) {
      if (player.playing || player.paused) {
        await ensureNowPlayingCard(player).catch(() => {})
      }
      continue
    }
    const refreshed = await refreshNowPlaying(
      player as never,
      client as unknown as Parameters<typeof refreshNowPlaying>[1]
    ).catch(() => false)
    if (!refreshed) {
      const msg = player.nowPlayingMessage as
        | { edit?: unknown }
        | null
        | undefined
      if (typeof msg?.edit === 'function') {
        player.nowPlayingMessage = null
        forgetNowPlayingPointer(player.guildId)
        await ensureNowPlayingCard(player).catch(() => {})
      }
    }
  }
}

const nowPlayingRefreshTimer = setInterval(() => {
  void refreshNowPlayingCards().catch(() => {})
}, NOW_PLAYING_REFRESH_INTERVAL)
nowPlayingRefreshTimer.unref?.()

const PLAYBACK_AUTO_RECOVER = process.env.PLAYBACK_AUTO_RECOVER === 'true'
const PLAYBACK_DEBUG = process.env.PLAYBACK_DEBUG !== 'false'

const SELF_DESTROY_WINDOW_MS = 3_000
const EXTERNAL_DESTROY_WINDOW_MS = 60_000
const EXTERNAL_DESTROY_THRESHOLD = 3

const selfDestroyedAt = new Map<string, number>()
const externalDestroys: number[] = []
let duplicateWarnedAt = 0

const noteSelfDestroy = (guildId: string) => {
  selfDestroyedAt.set(guildId, Date.now())
}

const notePlayerDestroyed = (player: Player) => {
  const guildId = String(player.guildId)
  const self = selfDestroyedAt.get(guildId) ?? 0
  if (Date.now() - self <= SELF_DESTROY_WINDOW_MS) return

  const now = Date.now()
  externalDestroys.push(now)
  while (
    externalDestroys.length > 0 &&
    now - (externalDestroys[0] ?? 0) > EXTERNAL_DESTROY_WINDOW_MS
  ) {
    externalDestroys.shift()
  }

  if (externalDestroys.length < EXTERNAL_DESTROY_THRESHOLD) return
  if (now - duplicateWarnedAt < 30_000) return
  duplicateWarnedAt = now

  client.logger.error(
    `\n[FATAL] Another copy of this bot is connected to NodeLink (guild ${guildId} ` +
      'was destroyed by someone other than this process 3+ times in a minute).\n' +
      "Two instances with the same token keep destroying each other's players, so no " +
      'guild can play for more than a few seconds.\n' +
      'Stop the other instance (another PC, another window, or a panel/container) ' +
      'and keep exactly one running.\n'
  )
}

const tracedPlayers = new WeakSet<object>()
const PLAYER_TRACED_METHODS = [
  'stop',
  'destroy',
  'connect',
  'play',
  'seek',
  'pause',
  'resume'
] as const

function tracePlayerCalls(player: Player) {
  if (tracedPlayers.has(player)) return
  tracedPlayers.add(player)
  const target = player as unknown as Record<string, unknown>

  for (const method of PLAYER_TRACED_METHODS) {
    const original = target[method]
    if (typeof original !== 'function') continue

    target[method] = function tracedCall(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      try {
        const stack = (new Error().stack ?? '')
          .split('\n')
          .slice(2, 6)
          .map((line) => line.trim().replace(/^at\s+/, ''))
          .join(' <- ')
        client.logger.warn(
          `[Trace] guild=${player.guildId} ${method}() playing=${String(
            player.playing
          )} connected=${String(player.connected)} pos=${String(
            player.position
          )} :: ${stack}`
        )
      } catch {}
      if (method === 'destroy') noteSelfDestroy(String(player.guildId))
      return (original as (...params: unknown[]) => unknown).apply(this, args)
    }
  }
}

const playbackBeats = new Map<string, string>()

const logPlaybackBeat = (player: Player) => {
  const guildId = String(player.guildId)
  const track =
    (player.current as Track | null | undefined)?.info?.uri ??
    (player.current as Track | null | undefined)?.info?.title ??
    '-'
  const signature = `${String(player.playing)}|${String(
    player.paused
  )}|${String(player.connected)}|${track}`
  const previous = playbackBeats.get(guildId)
  const interesting = player.playing === true || signature !== previous
  playbackBeats.set(guildId, signature)

  if (!PLAYBACK_DEBUG || !interesting) return
  client.logger.info(
    `[Beat] guild=${guildId} playing=${String(player.playing)} paused=${String(
      player.paused
    )} connected=${String(player.connected)} pos=${String(
      player.position ?? 0
    )} queue=${String(player.queue?.size ?? 0)} track=${track}`
  )
}

const supervisePlayback = async () => {
  const players = (aqua as unknown as { players?: Map<string, Player> }).players
  if (!players || typeof players.values !== 'function') return

  for (const player of [...players.values()]) {
    if (!player || player.destroyed) continue
    try {
      tracePlayerCalls(player)
      logPlaybackBeat(player)
      await resumeGuildPlayback(player, {
        isSuppressed: isAutoResumeSuppressed,
        apply: PLAYBACK_AUTO_RECOVER
      })
    } catch (error) {
      console.error('[Playback] supervisor error:', error)
    }
  }
}

const playbackSupervisorTimer = setInterval(() => {
  void supervisePlayback().catch(() => {})
}, PLAYBACK_SUPERVISOR_INTERVAL)
playbackSupervisorTimer.unref?.()

process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason)
})
process.on('uncaughtException', (error) => {
  console.error('[UncaughtException]', error)
})

aqua.on('autoplayFailed', (player: Player) => {
  void maybeNodeLinkAutoplay(player)
})

aqua.on('nodeError', (node, error) => {
  console.error(`Node [${node.name}] error: ${error.message}`)
})

aqua.on('socketClosed', (player, payload) => {
  const code = payload?.code ?? 'unknown'
  dumpTrace?.(`socketClosed code=${code}`, player.guildId)
  if (!shouldLogSocketClose(player.guildId, code)) return

  client.logger.warn(
    `[Voice] Socket closed guild=${player.guildId} code=${code}`
  )
})

const lastNodeSessionId = new Map<string, string>()

const checkNodeSessionRestart = (node: Player['nodes']) => {
  const sessionKey = String(node?.name ?? 'node')
  const newSessionId = String((node as { sessionId?: string })?.sessionId ?? '')
  if (!newSessionId) return
  const previousSessionId = lastNodeSessionId.get(sessionKey)
  lastNodeSessionId.set(sessionKey, newSessionId)
  if (!previousSessionId || previousSessionId === newSessionId) return

  let invalidated = 0
  const players = (aqua as unknown as { players?: Map<string, Player> }).players
  for (const player of players?.values() ?? []) {
    if (!player || player.destroyed) continue
    const connection = player.connection as
      | { sessionId?: string | null }
      | null
      | undefined
    if (connection) connection.sessionId = null
    player.connected = false
    invalidated++
  }
  client.logger.warn(
    `[Node] NodeLink restarted (session ${previousSessionId} -> ${newSessionId}); invalidated stale voice state for ${invalidated} player(s).`
  )
  try {
    reconnectAllTwentyFourSevenPlayers(client as any)
  } catch (error) {
    client.logger.warn(
      `Failed to reconnect 24/7 players after the node restart: ${error}`
    )
  }
}

aqua.on('nodeConnect', (node) => {
  setTimeout(() => {
    try {
      checkNodeSessionRestart(node)
    } catch {}
  }, 2500).unref?.()

  const nodes = (aqua as unknown as { nodes?: unknown }).nodes
  const list: unknown[] =
    nodes instanceof Map
      ? [...nodes.values()]
      : Array.isArray(nodes)
        ? nodes
        : []
  const sessions = list
    .map((entry) =>
      String((entry as { sessionId?: string } | undefined)?.sessionId ?? '?')
    )
    .join(',')
  client.logger.warn(
    `[Node] CONNECTED ${node?.name ?? 'node'} session=${
      (node as unknown as { sessionId?: string })?.sessionId ?? '?'
    } totalNodes=${list.length} [${sessions}]`
  )
  if (list.length > 1) {
    client.logger.error(
      `[Node] FATAL: ${list.length} NodeLink node sessions are registered in this process (${sessions}). ` +
        'Each player will be recreated on the other node and audio will stop. Check NODE_HOST/NODE_PORT and make sure Aqua is initialised once.'
    )
  }

  const rearmed = armPlaybackRecovery()
  if (rearmed > 0) {
    client.logger.info(
      `[Playback] Node back up; re-arming recovery for ${rearmed} guild(s).`
    )
  }

  if (!hasRestoreFinished()) {
    void resumeSavedPlayback(aqua as never, (message) =>
      client.logger.info(message)
    )
      .then(async (restored) => {
        if (restored > 0) await savePlaybackNow(aqua as never).catch(() => {})
      })
      .catch(() => {})
  }
})

aqua.on('nodeDisconnect', (_, reason) => {
  dumpTrace?.(`nodeDisconnect reason=${JSON.stringify(reason)}`)
  const details =
    typeof reason === 'string' ? reason : JSON.stringify(reason ?? {})
  client.logger.info(`Node disconnected: ${details}`)
})

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

initDatabase()
  .then(() => loadNowPlayingPointers())
  .then(() => acquireSocketLock())
  .then(async (lockOk) => {
    if (!lockOk) {
      releaseInstanceLock()
      process.exit(1)
    }
    await clearStaleSaveLock().catch(() => {})
    return client.start()
  })
  .then(async () => {
    await client
      .uploadCommands({ cachePath: './commands.json' })
      .catch(() => {})
    try {
      registerVoiceManager(client as any)
    } catch (err) {
      client.logger.warn(`Failed to register voice manager: ${err}`)
    }

    try {
      startAdminApi({ aqua, client })
    } catch (error) {
      client.logger.warn(
        `[AdminAPI] Failed to start: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    await purgeStaleNowPlayingMessages(
      client as unknown as Parameters<typeof purgeStaleNowPlayingMessages>[0]
    )
      .then(({ purged, failed, kept }) => {
        if (purged > 0 || failed > 0) {
          client.logger.info(
            `[NowPlaying] Removed ${purged} stale card(s) from a previous run${
              kept > 0 ? `, kept ${kept} still in use` : ''
            }${failed > 0 ? `, ${failed} could not be deleted` : ''}`
          )
        }
      })
      .catch((err) => {
        client.logger.warn(`[NowPlaying] Stale card cleanup failed: ${err}`)
      })
  })
  .catch((error) => {
    console.error('Startup failed:', error)
    process.exit(1)
  })

declare module 'seyfert' {
  interface SeyfertRegistry {
    client: ParseClient<typeof client> & { aqua: InstanceType<typeof Aqua> }
    langs: ParseLocales<typeof English>
    middlewares: typeof middlewares
    plugins: typeof plugins
  }
}
