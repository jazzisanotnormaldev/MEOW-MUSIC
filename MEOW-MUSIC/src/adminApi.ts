import { timingSafeEqual } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import type { Aqua, Player } from 'aqualink'
import {
  getNpNotifyEnabled,
  setNpNotifyEnabled
} from './shared/nowPlayingNotify.ts'
import { recallPlayer } from './shared/player.ts'
import {
  getRadioPrefs,
  RADIO_PREFS_CAPS,
  type RadioPrefs
} from './shared/smartRadio.ts'
import { normalizeTransitionSeconds } from './shared/transitionFade.ts'
import type { Playlist } from './shared/types.ts'
import { invalidatePlaylistNameCache } from './shared/utils.ts'
import {
  getDatabase,
  getPlaylistsCollection,
  getPlaylistTracks,
  getTracksCollection
} from './utils/db.ts'
import {
  _functions as dbFunctions,
  type GuildSettings,
  getGuildSettings,
  updateGuildSettingsSync,
  ValidationError
} from './utils/db_helper.ts'
import {
  calculatePlaylistAggregate,
  playlistLockKey,
  userPlaylistsLockKey,
  validatePlaylistCreation,
  withPlaylistMutationLock
} from './utils/playlistMutations.ts'
import { generateSortableId } from './utils/simpleDB.ts'

const DEFAULT_PORT = 4311
const BODY_LIMIT = 64 * 1024
const SNOWFLAKE_RE = /^\d{17,20}$/
const DOC_ID_RE = /^[A-Za-z0-9-]{1,64}$/

type GuildCacheLike = { values?: () => unknown }
type ClientLike = { cache?: { guilds?: GuildCacheLike } }
type AdminApiOptions = { aqua: Aqua; client: ClientLike }

type PlayerSummarySource = {
  connected?: boolean
  playing?: boolean
  paused?: boolean
  position?: number
  current?: { info?: { title?: string }; title?: string } | null
  queue?: { size?: number }
}

const SETTINGS_PATCH_FIELDS = new Set([
  'twentyFourSevenEnabled',
  'autoplayEnabled',
  'textChannelId',
  'lang',
  'transitionSeconds'
])

const RADIO_PATCH_FIELDS: Record<
  'likedArtists' | 'likedSongs' | 'dislikedArtists' | 'dislikedSongs',
  number
> = {
  likedArtists: RADIO_PREFS_CAPS.artists,
  likedSongs: RADIO_PREFS_CAPS.songs,
  dislikedArtists: RADIO_PREFS_CAPS.artists,
  dislikedSongs: RADIO_PREFS_CAPS.songs
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload)
  })
  res.end(payload)
}

const readJson = async (req: IncomingMessage): Promise<unknown> => {
  const type = String(req.headers['content-type'] ?? '').toLowerCase()
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'content-type must be application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > BODY_LIMIT) {
      req.resume()
      throw new HttpError(413, 'body too large')
    }
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'invalid JSON')
  }
}

const isAuthorized = (req: IncomingMessage, token: string): boolean => {
  const expected = Buffer.from(`Bearer ${token}`)
  const given = Buffer.from(String(req.headers.authorization ?? ''))
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const isLoopback = (req: IncomingMessage): boolean => {
  const address = req.socket.remoteAddress ?? ''
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  )
}

const requireSnowflake = (value: string | null, field: string): string => {
  if (!value || !SNOWFLAKE_RE.test(value)) {
    throw new HttpError(400, `invalid ${field}`)
  }
  return value
}

const requireDocId = (value: string, field: string): string => {
  if (!DOC_ID_RE.test(value)) throw new HttpError(400, `invalid ${field}`)
  return value
}

const listGuildIds = async (client: ClientLike): Promise<string[]> => {
  try {
    const guilds = client.cache?.guilds
    if (typeof guilds?.values !== 'function') return []
    const values = await Promise.resolve(guilds.values())
    if (!Array.isArray(values)) return []
    return values
      .map((guild) => String((guild as { id?: unknown })?.id ?? ''))
      .filter((id) => SNOWFLAKE_RE.test(id))
  } catch {
    return []
  }
}

const getPlayer = (aqua: Aqua, guildId: string): Player | undefined => {
  const fromAqua = (
    aqua as unknown as { players?: Map<string, Player> }
  ).players?.get(guildId)
  if (fromAqua && !fromAqua.destroyed) return fromAqua
  return recallPlayer(guildId) as Player | undefined
}

const playerSummary = (aqua: Aqua, guildId: string) => {
  const player = getPlayer(aqua, guildId)
  if (!player || player.destroyed) {
    return {
      connected: false,
      playing: false,
      paused: false,
      position: 0,
      currentTrack: null,
      queueSize: 0
    }
  }
  const source = player as unknown as PlayerSummarySource
  const current = source.current
  return {
    connected: source.connected === true,
    playing: source.playing === true,
    paused: source.paused === true,
    position: Number.isFinite(Number(source.position))
      ? Number(source.position)
      : 0,
    currentTrack:
      current?.info?.title ?? current?.title ?? (null as string | null),
    queueSize: Number(source.queue?.size ?? 0)
  }
}

const validateSettingsPatch = (
  input: unknown,
  guildId: string
): Partial<GuildSettings> => {
  if (!isPlainObject(input)) throw new HttpError(400, 'body must be an object')
  const updates: Partial<GuildSettings> = {}

  for (const [key, value] of Object.entries(input)) {
    if (!SETTINGS_PATCH_FIELDS.has(key)) {
      throw new HttpError(400, `unknown field: ${key}`)
    }
    switch (key) {
      case 'twentyFourSevenEnabled':
      case 'autoplayEnabled':
        if (typeof value !== 'boolean') {
          throw new HttpError(400, `${key} must be a boolean`)
        }
        updates[key] = value
        break
      case 'textChannelId':
        if (
          value !== null &&
          (typeof value !== 'string' || !SNOWFLAKE_RE.test(value))
        ) {
          throw new HttpError(400, 'textChannelId must be a channel id or null')
        }
        updates.textChannelId = value
        break
      case 'lang':
        if (typeof value !== 'string' || !dbFunctions.isValidLang(value)) {
          throw new HttpError(400, 'unsupported language')
        }
        updates.lang = value
        break
      case 'transitionSeconds':
        if (value !== null && typeof value !== 'number') {
          throw new HttpError(400, 'transitionSeconds must be a number')
        }
        updates.transitionSeconds = normalizeTransitionSeconds(value)
        break
    }
  }

  if (!Object.keys(updates).length) {
    throw new HttpError(400, 'no fields to update')
  }

  if (updates.twentyFourSevenEnabled === true) {
    const voiceChannelId = getGuildSettings(guildId).voiceChannelId
    if (!voiceChannelId) {
      throw new HttpError(
        400,
        'join a voice channel and run /247 in Discord first'
      )
    }
  }

  return updates
}

const playlistForUser = (playlistId: string, userId: string) => {
  requireDocId(playlistId, 'playlist id')
  const playlist = getPlaylistsCollection().findOne(
    { _id: playlistId, userId },
    { fields: ['_id', 'userId', 'name', 'trackCount', 'totalDuration'] }
  )
  if (!playlist) throw new HttpError(404, 'playlist not found')
  return playlist
}

const listPlaylists = (userId: string) =>
  getPlaylistsCollection().find(
    { userId },
    {
      sort: { lastModified: -1 },
      fields: [
        '_id',
        'name',
        'description',
        'trackCount',
        'totalDuration',
        'playCount',
        'lastModified',
        'createdAt'
      ]
    }
  )

const createPlaylist = async (userId: string, body: unknown) => {
  if (!isPlainObject(body) || typeof body.name !== 'string') {
    throw new HttpError(400, 'name is required')
  }
  const name = body.name.trim()
  if (!name) throw new HttpError(400, 'name is required')
  if (name.length > 50) throw new HttpError(400, 'name too long')

  return withPlaylistMutationLock(userPlaylistsLockKey(userId), () => {
    const collection = getPlaylistsCollection()
    const existing = collection.findOne({ userId, name }, { fields: ['_id'] })
    if (existing) throw new HttpError(409, 'a playlist with that name exists')

    const validation = validatePlaylistCreation(
      name,
      collection.count({ userId })
    )
    if (validation === 'name-too-long')
      throw new HttpError(400, 'name too long')
    if (validation === 'playlist-limit') {
      throw new HttpError(400, 'playlist limit reached')
    }

    const timestamp = new Date().toISOString()
    const playlist: Playlist = {
      _id: generateSortableId(),
      userId,
      name,
      createdAt: timestamp,
      lastModified: timestamp,
      playCount: 0,
      totalDuration: 0,
      trackCount: 0
    }
    collection.insert(playlist)
    invalidatePlaylistNameCache(userId)
    return playlist
  })
}

const renamePlaylist = async (
  userId: string,
  playlistId: string,
  body: unknown
) => {
  if (!isPlainObject(body) || typeof body.name !== 'string') {
    throw new HttpError(400, 'name is required')
  }
  const name = body.name.trim()
  if (!name) throw new HttpError(400, 'name is required')
  if (name.length > 50) throw new HttpError(400, 'name too long')

  const playlist = playlistForUser(playlistId, userId)
  const oldName = String(playlist.name ?? '')

  return withPlaylistMutationLock(playlistLockKey(userId, oldName), () => {
    const collection = getPlaylistsCollection()
    const duplicate = collection.findOne(
      { userId, name, _id: { $ne: playlistId } },
      { fields: ['_id'] }
    )
    if (duplicate) throw new HttpError(409, 'a playlist with that name exists')

    const updated = collection.update(
      { _id: playlistId, userId },
      { name, lastModified: new Date().toISOString() }
    )
    if (updated !== 1) throw new HttpError(404, 'playlist not found')
    invalidatePlaylistNameCache(userId)
    return collection.findById(playlistId)
  })
}

const deletePlaylist = (userId: string, playlistId: string) => {
  playlistForUser(playlistId, userId)
  getDatabase().transaction(() => {
    getTracksCollection().delete({ playlistId })
    getPlaylistsCollection().delete({ _id: playlistId, userId })
  })
  invalidatePlaylistNameCache(userId)
  return { deleted: true }
}

const playlistTracks = (userId: string, playlistId: string) => {
  const playlist = playlistForUser(playlistId, userId)
  return {
    playlist,
    tracks: getPlaylistTracks(playlistId)
  }
}

const removeTrack = (userId: string, playlistId: string, trackId: string) => {
  playlistForUser(playlistId, userId)
  requireDocId(trackId, 'track id')
  const tracks = getTracksCollection()
  const track = tracks.findOne(
    { _id: trackId, playlistId },
    { fields: ['_id'] }
  )
  if (!track) throw new HttpError(404, 'track not found')

  getDatabase().transaction(() => {
    const deleted = tracks.delete({ _id: trackId, playlistId })
    if (deleted !== 1) throw new Error('track was not deleted')
    const aggregate = calculatePlaylistAggregate(
      tracks.find({ playlistId }, { fields: ['duration'] })
    )
    const updated = getPlaylistsCollection().update(
      { _id: playlistId },
      { lastModified: new Date().toISOString(), ...aggregate }
    )
    if (updated !== 1) throw new Error('playlist metadata was not updated')
  })
  return { deleted: true }
}

const validateRadioPatch = (input: unknown): Partial<RadioPrefs> => {
  if (!isPlainObject(input)) throw new HttpError(400, 'body must be an object')
  const updates: Partial<RadioPrefs> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!(key in RADIO_PATCH_FIELDS)) {
      throw new HttpError(400, `unknown field: ${key}`)
    }
    if (
      !Array.isArray(value) ||
      value.some((entry) => typeof entry !== 'string')
    ) {
      throw new HttpError(400, `${key} must be an array of strings`)
    }
    const cap = RADIO_PATCH_FIELDS[key as keyof typeof RADIO_PATCH_FIELDS]
    const cleaned = value
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(-cap)
    updates[key as keyof typeof RADIO_PATCH_FIELDS] = cleaned
  }
  if (!Object.keys(updates).length)
    throw new HttpError(400, 'no fields to update')
  return updates
}

const saveRadioPrefs = (guildId: string, updates: Partial<RadioPrefs>) => {
  const current = getRadioPrefs(guildId)
  const next = { ...current, ...updates }
  const doc = {
    _id: guildId,
    guildId,
    ...next,
    updatedAt: new Date().toISOString()
  }
  const collection =
    getDatabase().collection<Record<string, unknown>>('radioPrefs')
  if (!collection.update({ _id: guildId }, doc)) collection.insert(doc)
  return getRadioPrefs(guildId)
}

const handle = async (
  req: IncomingMessage,
  res: ServerResponse,
  options: AdminApiOptions
): Promise<boolean> => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const method = req.method ?? 'GET'

  if (method === 'GET' && path === '/health') {
    sendJson(res, 200, { ok: true, guilds: await listGuildIds(options.client) })
    return true
  }

  const playerMatch = path.match(/^\/player\/([^/]+)$/)
  if (playerMatch && method === 'GET') {
    const guildId = requireSnowflake(playerMatch[1] ?? null, 'guild id')
    sendJson(res, 200, playerSummary(options.aqua, guildId))
    return true
  }

  const settingsMatch = path.match(/^\/guilds\/([^/]+)\/settings$/)
  if (settingsMatch) {
    const guildId = requireSnowflake(settingsMatch[1] ?? null, 'guild id')
    if (method === 'GET') {
      sendJson(res, 200, getGuildSettings(guildId))
      return true
    }
    if (method === 'PATCH') {
      const updates = validateSettingsPatch(await readJson(req), guildId)
      updateGuildSettingsSync(guildId, updates)
      const player = getPlayer(options.aqua, guildId)
      if (typeof updates.autoplayEnabled === 'boolean') {
        player?.setAutoplay?.(updates.autoplayEnabled)
      }
      if (typeof updates.twentyFourSevenEnabled === 'boolean') {
        const { refresh247Cache } = await import('./events/voiceStateUpdate.ts')
        refresh247Cache()
      }
      sendJson(res, 200, getGuildSettings(guildId))
      return true
    }
  }

  const playlistsMatch = path.match(/^\/guilds\/([^/]+)\/playlists$/)
  if (playlistsMatch) {
    const guildId = requireSnowflake(playlistsMatch[1] ?? null, 'guild id')
    const userId = requireSnowflake(url.searchParams.get('userId'), 'userId')
    if (method === 'GET') {
      sendJson(res, 200, { guildId, userId, playlists: listPlaylists(userId) })
      return true
    }
    if (method === 'POST') {
      const playlist = await createPlaylist(userId, await readJson(req))
      sendJson(res, 201, playlist)
      return true
    }
  }

  const playlistMatch = path.match(/^\/guilds\/([^/]+)\/playlists\/([^/]+)$/)
  if (playlistMatch) {
    requireSnowflake(playlistMatch[1] ?? null, 'guild id')
    const playlistId = playlistMatch[2] ?? ''
    const userId = requireSnowflake(url.searchParams.get('userId'), 'userId')
    if (method === 'PATCH') {
      sendJson(
        res,
        200,
        await renamePlaylist(userId, playlistId, await readJson(req))
      )
      return true
    }
    if (method === 'DELETE') {
      sendJson(res, 200, deletePlaylist(userId, playlistId))
      return true
    }
  }

  const tracksMatch = path.match(
    /^\/guilds\/([^/]+)\/playlists\/([^/]+)\/tracks$/
  )
  if (tracksMatch && method === 'GET') {
    requireSnowflake(tracksMatch[1] ?? null, 'guild id')
    const userId = requireSnowflake(url.searchParams.get('userId'), 'userId')
    sendJson(res, 200, playlistTracks(userId, tracksMatch[2] ?? ''))
    return true
  }

  const trackMatch = path.match(
    /^\/guilds\/([^/]+)\/playlists\/([^/]+)\/tracks\/([^/]+)$/
  )
  if (trackMatch && method === 'DELETE') {
    requireSnowflake(trackMatch[1] ?? null, 'guild id')
    const userId = requireSnowflake(url.searchParams.get('userId'), 'userId')
    sendJson(
      res,
      200,
      removeTrack(userId, trackMatch[2] ?? '', trackMatch[3] ?? '')
    )
    return true
  }

  const radioMatch = path.match(/^\/guilds\/([^/]+)\/radio$/)
  if (radioMatch) {
    const guildId = requireSnowflake(radioMatch[1] ?? null, 'guild id')
    if (method === 'GET') {
      sendJson(res, 200, getRadioPrefs(guildId))
      return true
    }
    if (method === 'PATCH') {
      sendJson(
        res,
        200,
        saveRadioPrefs(guildId, validateRadioPatch(await readJson(req)))
      )
      return true
    }
  }

  const notificationsMatch = path.match(/^\/guilds\/([^/]+)\/notifications$/)
  if (notificationsMatch) {
    const guildId = requireSnowflake(notificationsMatch[1] ?? null, 'guild id')
    const userId = requireSnowflake(url.searchParams.get('userId'), 'userId')
    if (method === 'GET') {
      sendJson(res, 200, {
        guildId,
        userId,
        enabled: getNpNotifyEnabled(guildId, userId)
      })
      return true
    }
    if (method === 'PATCH') {
      const body = await readJson(req)
      if (!isPlainObject(body) || typeof body.enabled !== 'boolean') {
        throw new HttpError(400, 'enabled must be a boolean')
      }
      sendJson(res, 200, {
        guildId,
        userId,
        enabled: setNpNotifyEnabled(guildId, userId, body.enabled)
      })
      return true
    }
  }

  return false
}

export const startAdminApi = (options: AdminApiOptions): Server | null => {
  const token = process.env.BOT_ADMIN_TOKEN
  if (!token) {
    console.warn('[AdminAPI] BOT_ADMIN_TOKEN is not set; admin API disabled.')
    return null
  }
  const port = Number(process.env.BOT_ADMIN_PORT ?? DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.warn('[AdminAPI] invalid BOT_ADMIN_PORT; admin API disabled.')
    return null
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (!isLoopback(req) || !isAuthorized(req, token)) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      try {
        const handled = await handle(req, res, options)
        if (!handled) sendJson(res, 404, { error: 'not found' })
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message })
        } else if (error instanceof ValidationError) {
          sendJson(res, 400, { error: error.message })
        } else {
          console.error(
            '[AdminAPI] request failed:',
            error instanceof Error ? error.message : 'unknown error'
          )
          sendJson(res, 500, { error: 'internal error' })
        }
      }
    })()
  })

  server.on('error', (error) => {
    console.warn(
      `[AdminAPI] could not listen on 127.0.0.1:${port}: ${error.message}`
    )
  })
  server.listen(port, '127.0.0.1', () => {
    console.log(`[AdminAPI] listening on http://127.0.0.1:${port}`)
  })
  return server
}
