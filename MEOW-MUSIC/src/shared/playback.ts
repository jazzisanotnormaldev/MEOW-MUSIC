import { lru } from 'tiny-lru'
import { getErrorCode, getMemberVoiceState } from '../utils/interactions.ts'
import type {
  AquaClientLike,
  InteractionLike,
  PlayerLike,
  TrackLike,
  UserLike
} from './helperTypes.ts'
import { clearAutoplaySuppression } from './playbackIntent.ts'
import { ensureAquaInitialized, getOrCreatePlayer } from './player.ts'
import { setNodePaused } from './transitionFade.ts'
import {
  isSpotifyTrack,
  resolveSpotifyPlaylistTracks,
  resolveSpotifyTrack
} from './spotifyMatch.ts'
import { withTimeout } from './utils.ts'
import { authorizeVoiceControl } from './voiceAuthorization.ts'

const RESOLVE_CACHE = lru<{
  tracks: unknown[]
  loadType: string
  result: unknown
}>(50, 30_000) // 50 queries, 30s TTL

const traceVoice = (...args: unknown[]) => {
  if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true')
    console.log('[Voice]', ...args)
}

type VoiceContextLike = {
  guildId?: string | null | undefined
  channelId?: string | null | undefined
  member?: InteractionLike['member']
  client: AquaClientLike
}

type ResolveAndQueueOptions = {
  client: AquaClientLike
  player: PlayerLike
  query: string
  requester: UserLike
  source?: string
  preferLyrics?: boolean
}

export const getPlayerVoiceChannelId = (player: PlayerLike): string | null =>
  player?.voiceChannel || player?._lastVoiceChannel || null

export const ensurePlayerForVoice = async (
  ctx: VoiceContextLike,
  textChannel = ctx.channelId || null
): Promise<PlayerLike | null> => {
  const guildId = ctx.guildId
  if (!guildId) return null
  const voiceState = await getMemberVoiceState(ctx)
  const voiceChannelId = voiceState?.channelId
  traceVoice('join request', {
    guildId,
    voiceChannelId,
    textChannel
  })
  if (!voiceChannelId) return null

  const aquaReady = await ensureAquaInitialized(ctx.client)
  if (!aquaReady) {
    throw new Error(
      'NodeLink is not connected yet. Please try again in a moment.'
    )
  }

  const player =
    getOrCreatePlayer(ctx.client, {
      guildId,
      voiceChannel: voiceChannelId,
      textChannel
    }) ?? null

  traceVoice('join result', {
    guildId,
    playerGuild: player?.guildId,
    playerChannel: player?.voiceChannel,
    destroyed: player?.destroyed
  })

  if (player?.guildId && String(player.guildId) !== String(guildId)) {
    console.error(
      `[Voice] refusing cross-guild player: requested ${guildId}, got ${player.guildId}`
    )
    return null
  }

  return player
}

export const SEARCH_SOURCES = [
  'ytsearch',
  'scsearch',
  'spsearch',
  'dzsearch',
  'amsearch'
] as const

export type ResolveWithFallbackResult = {
  tracks?: unknown[]
  loadType?: string
  source?: string
}

const isHttpUrl = (query: string) => /^https?:\/\//i.test(query.trim())

const VIDEO_TITLE_PATTERNS = [
  /\bofficial\s+(?:music\s+)?video\b/i,
  /\bmusic\s+video\b/i,
  /\bvideo\s*clip\b/i,
  /\b(?:m\/v|mv)\b/i,
  /\bclip\s+officiel\b/i,
  /\bv[ií]deo\s+oficial\b/i,
  /\bvideoclip\b/i,
  /\bperformance\s+video\b/i,
  /官方\s*(?:mv|music\s*video)/i,
  /뮤직비디오/i
]

const AUDIO_TEXT_SCORES: Array<[RegExp, number]> = [
  [/\btopic\b/i, 50],
  [/\bofficial\s+audio\b/i, 45],
  [/\bauto[- ]?generated\b/i, 35],
  [/\baudio\b/i, 30],
  [/\blyric(?:s|\s+video)?\b/i, 15],
  [/\bvisuali[sz]er\b/i, 12],
  [/\bfull\s+album\b/i, 8]
]

const readTrackText = (
  track: unknown,
  key: 'title' | 'author' | 'identifier' | 'uri' | 'sourceName'
): string => {
  const value = track as
    | {
        info?: Record<string, unknown>
        title?: unknown
        author?: unknown
        identifier?: unknown
        uri?: unknown
        sourceName?: unknown
      }
    | null
    | undefined
  const text = value?.info?.[key] ?? value?.[key]
  return typeof text === 'string' ? text : ''
}

const UNWANTED_VERSIONS: Array<[RegExp, number]> = [
  [/\bcover\b/i, -90],
  [/\ba\s?capp?ella\b/i, -90],
  [/\bvocals?\s+only\b/i, -90],
  [/\bkaraoke\b/i, -90],
  [/\binstrumental\b/i, -90],
  [/\btribute\b/i, -90],
  [/\bmade\s+famous\b/i, -90],
  [/\bnightcore\b/i, -90],
  [/\bslowed\b/i, -90],
  [/\bsped\s*up\b/i, -90],
  [/\bspeed\s*up\b/i, -90],
  [/\b8d\b/i, -90],
  [/\breverb\b/i, -90],
  [/\bremix\b/i, -80],
  [/\bmashup\b/i, -90],
  [/\blive\b/i, -80],
  [/\bconcert\b/i, -80],
  [/\breaction\b/i, -80],
  [/\bparody\b/i, -90],
  [/\bpiano\s+(?:version|cover)\b/i, -90],
  [/\bmusic\s+box\b/i, -90],
  [/\blullaby\b/i, -90],
  [/\b8\s*bit\b/i, -90],
  [/\blo-?fi\b/i, -70]
]

export const scoreTrackForAudio = (track: unknown, query?: string): number => {
  const title = readTrackText(track, 'title')
  const author = readTrackText(track, 'author')
  const haystack = `${title} ${author}`
  let score = 0

  const wantedQuery = query && !isHttpUrl(query) ? query : ''
  const wantsVersion = (pattern: RegExp): boolean =>
    wantedQuery !== '' && pattern.test(wantedQuery)

  if (
    !wantsVersion(
      /\b(?:official\s+(?:music\s+)?video|music\s+video|mv|videoclip|performance\s+video)\b/i
    ) &&
    VIDEO_TITLE_PATTERNS.some((pattern) => pattern.test(haystack))
  ) {
    score -= 100
  }

  for (const [pattern, weight] of UNWANTED_VERSIONS) {
    if (!pattern.test(haystack)) continue
    if (wantsVersion(pattern)) continue
    score += weight
  }

  let audioBonus = 0
  for (const [pattern, weight] of AUDIO_TEXT_SCORES) {
    if (pattern.test(haystack)) audioBonus += weight
  }
  score += Math.min(audioBonus, 30)

  if (/\bvevo\b/i.test(author)) score -= 5

  if (wantedQuery) {
    const wanted = significantTokens(wantedQuery)
    if (wanted.length) {
      const titleTokens = new Set(significantTokens(title))
      const authorTokens = new Set(significantTokens(author))
      const compactAuthor = author.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
      let relevance = 0
      for (const token of wanted) {
        if (titleTokens.has(token)) relevance += 1
        else if (
          authorTokens.has(token) ||
          (token.length >= 3 && compactAuthor.includes(token))
        ) {
          relevance += 0.5
        }
      }
      score += Math.min(1, relevance / wanted.length) * 100
    }
  }

  return score
}

export const rankSearchTracks = <T>(tracks: T[], query?: string): T[] => {
  if (tracks.length <= 1) return tracks
  if (query && isHttpUrl(query)) return tracks

  const scored = tracks.map((track, index) => ({
    track,
    index,
    score: scoreTrackForAudio(track, query)
  }))
  const preferred = scored.filter((entry) => entry.score >= 0)
  const pool = preferred.length ? preferred : scored

  return pool
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.track)
}

export const hasPreferredAudioTracks = (
  tracks: unknown[],
  query?: string
): boolean => tracks.some((track) => scoreTrackForAudio(track, query) >= 0)

export const songKeyOf = (track: unknown): string => {
  const tokens = significantTokens(readTrackText(track, 'title'))
  if (tokens.length) return [...tokens].sort().join(' ')
  const uri = readTrackText(track, 'uri')
  const identifier = readTrackText(track, 'identifier')
  return identifier || uri
}

export const sameSongKey = (left: string, right: string): boolean => {
  if (!left || !right) return false
  if (left === right) return true

  const a = new Set(left.split(' ').filter(Boolean))
  const b = new Set(right.split(' ').filter(Boolean))
  if (!a.size || !b.size) return false

  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let missing = 0
  for (const token of small) if (!large.has(token)) missing++
  return missing === 0 || missing / small.size <= 0.2
}

export const pickUnplayedTrack = <T>(
  tracks: T[],
  playedKeys: Iterable<string>
): T | null => {
  const played = [...playedKeys].filter(Boolean)
  if (!played.length) {
    for (const track of tracks) if (songKeyOf(track)) return track
    return null
  }

  for (const track of tracks) {
    const key = songKeyOf(track)
    if (!key) continue
    if (played.some((seen) => sameSongKey(seen, key))) continue
    return track
  }
  return null
}

export const autoplayCandidatePool = <T>(
  tracks: T[],
  playedKeys: Iterable<string>,
  seedKey?: string
): T[] => {
  const ranked = rankSearchTracks(tracks)
  const seenKeys: string[] = []
  const deduped: T[] = []

  for (const track of ranked) {
    const key = songKeyOf(track)
    if (!key) continue
    if (seedKey && sameSongKey(seedKey, key)) continue
    if (seenKeys.some((seen) => sameSongKey(seen, key))) continue
    seenKeys.push(key)
    deduped.push(track)
  }

  const played = [...playedKeys].filter(Boolean)
  const fresh = played.length
    ? deduped.filter((track) => {
        const key = songKeyOf(track)
        return !played.some((seen) => sameSongKey(seen, key))
      })
    : deduped
  const pool = fresh.length ? fresh : deduped

  const isYtmusicTrack = (track: T): boolean =>
    /music\.youtube\.com/i.test(readTrackText(track, 'uri')) ||
    readTrackText(track, 'sourceName').toLowerCase() === 'ytmusic'
  const nonYtmusic = pool.filter((track) => !isYtmusicTrack(track))
  return nonYtmusic.length ? nonYtmusic : pool
}

export const isOfficialAudioTrack = (track: unknown): boolean =>
  scoreTrackForAudio(track) >= 30

export const pickOfficialAudioMatch = <T>(
  candidates: T[],
  picked: unknown,
  query: string
): T | null => {
  const pickedKey = songKeyOf(picked)
  if (!pickedKey) return null
  for (const candidate of rankSearchTracks(candidates, query)) {
    if (!sameSongKey(pickedKey, songKeyOf(candidate))) continue
    if (scoreTrackForAudio(candidate) < 0) continue
    return candidate
  }
  return null
}



const LYRICS_UPLOAD_HINT = /\blyric(?:s|ed)?\b/i
const LYRICS_REJECT =
  /\bkaraoke\b|\binstrumental\b|\bslowed\b|\breverb\b|\bnightcore\b|\bspeed\s*up\b|\b8d\b|\bcover\b|\bremix\b|\bmashup\b|\breaction\b|\b8\s*bit\b|\blive\b|\bconcert\b|\btribute\b|\bparody\b|\bmusic\s+box\b|\blullaby\b|\blo-?fi\b/i

const TOKEN_NOISE = new Set([
  'lyric',
  'lyrics',
  'lyrical',
  'video',
  'official',
  'audio',
  'music',
  'song',
  'full',
  'version',
  'remastered',
  'hd',
  'hq',
  'mv',
  'm',
  'v',
  'feat',
  'ft',
  'the',
  'and',
  'with',
  'from',
  'you',
  'your'
])

const significantTokens = (value: string): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)) {
    const token = raw.trim()
    if (!token || token.length < 2 || TOKEN_NOISE.has(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

export const isLyricsUploadFor = (track: unknown, query: string): boolean => {
  const title = readTrackText(track, 'title')
  const author = readTrackText(track, 'author')
  const haystack = `${title} ${author}`
  if (!LYRICS_UPLOAD_HINT.test(haystack)) return false
  if (LYRICS_REJECT.test(`${title} ${author.replace(/\blyrics?\b/gi, '')}`)) {
    return false
  }

  const wanted = significantTokens(query)
  if (!wanted.length) return false

  const haystackTokens = new Set(significantTokens(`${title} ${author}`))
  let hits = 0
  for (const token of wanted) if (haystackTokens.has(token)) hits++
  return hits / wanted.length >= 0.66
}

export const pickLyricsTrack = <T>(tracks: T[], query: string): T | null => {
  let best: T | null = null
  let bestScore = Number.NEGATIVE_INFINITY

  for (const [index, track] of tracks.entries()) {
    if (!isLyricsUploadFor(track, query)) continue
    const score = scoreTrackForAudio(track, query) - index * 2
    if (score > bestScore) {
      bestScore = score
      best = track
    }
  }

  return best
}

const tryLyricsFirst = async ({
  client,
  query,
  requester,
  timeoutMs,
  totalTimeoutMs
}: {
  client: AquaClientLike
  query: string
  requester: UserLike
  timeoutMs: number
  totalTimeoutMs?: number
}): Promise<ResolveWithFallbackResult | null> => {
  const budget = Math.min(timeoutMs, totalTimeoutMs ?? timeoutMs)
  const debug =
    (process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true'

  try {
    const result = await withTimeout(
      client.aqua.resolve({
        query: `${query} lyrics`,
        requester,
        source: 'ytsearch'
      }),
      budget,
      'NodeLink lyrics search'
    )
    const tracks = Array.isArray(result?.tracks) ? result.tracks : []
    if (!tracks.length) return null

    const best = pickLyricsTrack(tracks, query)
    if (!best) {
      if (debug) {
        console.log(
          `[Search] lyrics-first: ${tracks.length} result(s), none matched — using normal ranking`
        )
      }
      return null
    }

    const rest = rankSearchTracks(
      tracks.filter((track) => track !== best),
      query
    )
    if (debug) {
      const info = (
        best as { info?: { title?: string; author?: string } } | undefined
      )?.info
      console.log(
        `[Search] lyrics-first: picked "${info?.title ?? '?'}" by "${info?.author ?? '?'}"`
      )
    }

    return {
      ...result,
      tracks: [best, ...rest],
      source: 'ytsearch'
    }
  } catch (error) {
    if (debug) {
      console.warn(
        '[Search] lyrics-first failed:',
        error instanceof Error ? error.message : error
      )
    }
    return null
  }
}

export const resolveWithFallback = async ({
  client,
  query,
  requester,
  source,
  timeoutMs = 15_000,
  totalTimeoutMs,
  preferLyrics = false,
  sources
}: {
  client: AquaClientLike
  query: string
  requester: UserLike
  source?: string
  timeoutMs?: number
  totalTimeoutMs?: number
  preferLyrics?: boolean
  sources?: readonly string[]
}): Promise<ResolveWithFallbackResult> => {
  const trimmed = query.trim()

  if (
    preferLyrics &&
    !isHttpUrl(trimmed) &&
    !LYRICS_UPLOAD_HINT.test(trimmed)
  ) {
    const lyricsResult = await tryLyricsFirst({
      client,
      query: trimmed,
      requester,
      timeoutMs,
      totalTimeoutMs
    })
    if (lyricsResult) return lyricsResult
  }

  const order = sources ?? SEARCH_SOURCES
  const candidates: Array<string | undefined> = source
    ? [source, ...order.filter((candidate) => candidate !== source)]
    : isHttpUrl(trimmed)
      ? [undefined]
      : [...order]

  let lastError: unknown = null
  let lastResult: ResolveWithFallbackResult | null = null
  const deadline = totalTimeoutMs ? Date.now() + totalTimeoutMs : null

  for (const candidate of candidates) {
    const remaining = deadline ? deadline - Date.now() : timeoutMs
    if (remaining <= 0) break
    const budget = Math.min(timeoutMs, remaining)

    try {
      const result = await withTimeout(
        client.aqua.resolve({
          query: trimmed,
          requester,
          ...(candidate ? { source: candidate } : {})
        }),
        budget,
        `NodeLink ${candidate || 'track'} resolve`
      )
      const tracks = Array.isArray(result?.tracks) ? result.tracks : []
      if (tracks.length) {
        const isSearch = Boolean(candidate)
        const ranked = isSearch ? rankSearchTracks(tracks, trimmed) : tracks
        const payload = { ...result, tracks: ranked, source: candidate }

        if (
          (process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true'
        ) {
          console.log(
            `[Search] ${candidate || 'track'} results=${tracks.length} audio=${ranked.length}`
          )
        }

        if (!isSearch || hasPreferredAudioTracks(tracks, trimmed))
          return payload
        lastResult = payload
        continue
      }
      lastResult = { ...result, source: candidate }
    } catch (error) {
      lastError = error
    }
  }

  if (lastResult) return lastResult
  if (lastError) {
    const reason =
      lastError instanceof Error ? lastError.message : String(lastError)
    throw new Error(
      `Could not search for "${trimmed}" — every source failed (last: ${reason})`
    )
  }
  return { loadType: 'empty', tracks: [] }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

export const ensurePlaybackStarted = async (
  player: PlayerLike,
  timeoutMs = 6_000
): Promise<boolean> => {
  if (!player || player.destroyed) return false
  if (player.playing && player.connected) return true

  const hasQueued = (player.queue?.size ?? 0) > 0
  if (!hasQueued && !player.current) return false

  const startedAt = Date.now()

  if (!player.playing) {
    try {
      await player.play?.()
    } catch (error) {
      const code = getErrorCode(error)
      if (code !== 10065 && code !== 10008) {
        console.error('[playback] play() failed:', error)
        return false
      }
    }
  }

  if (!player.paused) {
    void setNodePaused(
      player as unknown as Parameters<typeof setNodePaused>[0],
      false
    ).catch(() => {})
  }

  if (player.playing && player.connected) return true

  const deadline = startedAt + timeoutMs

  while (!player.destroyed && Date.now() < deadline) {
    if (player.connected) return true
    await sleep(400)
  }

  const connected = Boolean(player.connected)
  const playing = Boolean(player.playing)

  console.error('[playback] Voice connection did not establish', {
    guildId: player.guildId ?? 'unknown',
    voiceChannel: player.voiceChannel ?? null,
    connected,
    playing,
    paused: Boolean(player.paused),
    destroyed: Boolean(player.destroyed),
    queueSize: player.queue?.size ?? 0
  })

  return playing || connected
}

export const maybeStartPlayback = async (
  player: PlayerLike
): Promise<boolean> => {
  if (
    !player ||
    player.destroyed ||
    !player.queue ||
    (player.queue.size ?? 0) <= 0
  ) {
    return false
  }

  const guildId = String(player.guildId ?? '')
  if (guildId) clearAutoplaySuppression(guildId)

  if (player.paused) {
    try {
      await player.pause?.(false)
    } catch {}
  }

  return ensurePlaybackStarted(player)
}

export const cloneResolvedTrack = <T>(track: T): T => {
  if (!track || typeof track !== 'object') return track
  const source = track as Record<string, unknown>
  return {
    ...source,
    ...(source.info && typeof source.info === 'object'
      ? { info: { ...(source.info as Record<string, unknown>) } }
      : {}),
    ...(source.pluginInfo && typeof source.pluginInfo === 'object'
      ? { pluginInfo: { ...(source.pluginInfo as Record<string, unknown>) } }
      : {})
  } as T
}

export const resolveAndQueue = async ({
  client,
  player,
  query,
  requester,
  source,
  preferLyrics = false
}: ResolveAndQueueOptions) => {
  const cacheKey =
    (source ? `${source}:` : '') +
    (preferLyrics ? 'lyrics:' : '') +
    query.toLowerCase().trim()
  const cached = RESOLVE_CACHE.get(cacheKey)
  if (cached) {
    const loadType = cached.loadType
    const added =
      loadType === 'playlist'
        ? cached.tracks.map((track) => cloneResolvedTrack(track))
        : cached.tracks[0]
          ? [cloneResolvedTrack(cached.tracks[0])]
          : []
    const queue = player.queue
    for (const track of added) {
      if (typeof queue?.add === 'function') queue.add(track)
    }
    return { result: cached.result, added, loadType }
  }

  const result = await resolveWithFallback({
    client,
    query,
    requester,
    ...(source ? { source } : {}),
    ...(preferLyrics ? { preferLyrics } : {})
  })
  const tracks = Array.isArray(result?.tracks) ? result.tracks : []
  if (!tracks.length) {
    return { result, added: [], loadType: String(result?.loadType || '') }
  }
  const loadType = String(result?.loadType || '').toLowerCase()
  let added = loadType === 'playlist' ? tracks : tracks[0] ? [tracks[0]] : []
  if (
    loadType !== 'playlist' &&
    added.length === 1 &&
    isSpotifyTrack(added[0] as TrackLike)
  ) {
    const matched = await resolveSpotifyTrack({
      aqua: client.aqua,
      track: added[0] as TrackLike,
      requester
    })
    if (matched) added = [matched]
  }
  if (
    loadType === 'playlist' &&
    added.some((track) => isSpotifyTrack(track as TrackLike))
  ) {
    const resolution = await resolveSpotifyPlaylistTracks({
      aqua: client.aqua,
      tracks: added as TrackLike[],
      requester
    })
    added = resolution.tracks
    console.log(
      `[Spotify] playlist: matched ${resolution.replaced}/${resolution.attempted} track(s)${resolution.timedOut ? ' (time budget reached)' : ''}`
    )
  }
  const queue = player.queue
  for (const track of added) {
    if (typeof queue?.add === 'function') {
      queue.add(track)
    }
  }
  RESOLVE_CACHE.set(cacheKey, {
    tracks: added.map((track) => cloneResolvedTrack(track)),
    loadType,
    result
  })
  return { result, added, loadType }
}

export const ensureMemberCanControlPlayer = async (
  interaction: InteractionLike,
  player: PlayerLike,
  options: { requesterOnly?: boolean } = {}
) => {
  const memberVoice = await getMemberVoiceState(interaction)
  const memberVoiceChannelId = memberVoice?.channelId || null
  const playerVoiceChannelId = getPlayerVoiceChannelId(player)
  const requesterId = (
    player?.current?.requester as { id?: string } | undefined
  )?.id
  const authorization = authorizeVoiceControl({
    guildId: interaction.guildId,
    memberChannelId: memberVoiceChannelId,
    playerChannelId: playerVoiceChannelId,
    hasPlayer: true,
    requesterOnly: Boolean(options.requesterOnly),
    memberId: interaction.user.id,
    requesterId: requesterId ?? null
  })
  if (!authorization.ok) {
    const reason =
      authorization.reason === 'requester'
        ? 'You are not allowed to use this button.'
        : authorization.reason === 'player-channel'
          ? 'You must be in the same voice channel as the player.'
          : 'You must be in a voice channel to use this button.'
    return {
      ok: false,
      reason
    }
  }
  return { ok: true, memberVoiceChannelId, playerVoiceChannelId }
}
