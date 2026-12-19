
import type { ResolveResultLike, UserLike } from './helperTypes.ts'
import { withTimeout } from './utils.ts'

export type MatchableTrack = {
  title?: string
  author?: string
  duration?: number
  length?: number
  info?: {
    title?: string
    author?: string
    length?: number
    duration?: number
    uri?: string
    sourceName?: string
  }
}

export type SpotifySearchResult<TTrack> = {
  tracks?: TTrack[]
  loadType?: string
}

export type SpotifyResolver<TTrack> = {
  resolve: (options: {
    query: string
    requester: UserLike
    source?: string
  }) => Promise<SpotifySearchResult<TTrack> | ResolveResultLike<TTrack>>
}

const SEARCH_SOURCES = ['ytmsearch', 'ytsearch'] as const
const DEFAULT_SEARCH_TIMEOUT_MS = 7_000

export const SPOTIFY_MATCH_CONCURRENCY = 4
export const SPOTIFY_MATCH_TOTAL_MS = 60_000

const TITLE_NOISE = new Set([
  'official',
  'video',
  'audio',
  'lyric',
  'lyrics',
  'visualizer',
  'visualiser',
  'remaster',
  'remastered',
  'version',
  'edit',
  'edition',
  'deluxe',
  'hd',
  'hq',
  '4k',
  'mv',
  'feat',
  'ft',
  'featuring',
  'explicit',
  'clean',
  'album',
  'single',
  'full'
])

const REJECTED_VERSIONS: RegExp[] = [
  /\bcover\b/i,
  /\bkaraoke\b/i,
  /\binstrumental\b/i,
  /\btribute\b/i,
  /\bmade\s+famous\b/i,
  /\bnightcore\b/i,
  /\bslowed\b/i,
  /\bsped\s*up\b/i,
  /\bspeed\s*up\b/i,
  /\b8d\b/i,
  /\breverb\b/i,
  /\bremix\b/i,
  /\bmashup\b/i,
  /\blive\b/i,
  /\bconcert\b/i,
  /\breaction\b/i,
  /\bparody\b/i,
  /\bpiano\s+(?:version|cover)\b/i,
  /\bmusic\s+box\b/i,
  /\blullaby\b/i,
  /\b8\s*bit\b/i,
  /\bradio\s+edit\b/i
]

const VIDEO_MARKERS: RegExp[] = [/\bvideo\b/i, /\bmv\b/i, /vevo/i]

const NOISE_BRACKET =
  /\s*[([][^)\]]*\b(?:official|audio|video|lyric|lyrics|visuali[sz]er|remaster(?:ed)?|hd|hq|4k|mv|m\/v|color\s*coded|explicit|clean)\b[^)\]]*[)\]]/gi
const NOISE_SUFFIX =
  /\s*[-–—]\s*(?:official\s*(?:music\s*)?video|official\s*audio|audio|lyric(?:s|\s+video)?|visuali[sz]er|remaster(?:ed)?(?:\s*\d{4})?|hd|hq|4k|mv|m\/v)\s*$/gi

const stripUploadNoise = (value: string): string =>
  value.replace(NOISE_BRACKET, ' ').replace(NOISE_SUFFIX, ' ')

export const normalizeMatchText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(?:feat|ft|featuring)\b\.?/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const trackTitle = (track: MatchableTrack | null | undefined): string =>
  String(track?.info?.title ?? track?.title ?? '')

const trackAuthor = (track: MatchableTrack | null | undefined): string =>
  String(track?.info?.author ?? track?.author ?? '')

const trackLength = (track: MatchableTrack | null | undefined): number => {
  const length =
    track?.info?.length ?? track?.info?.duration ?? track?.length ?? 0
  return Number.isFinite(length) && length > 0 ? Number(length) : 0
}

export const isSpotifyTrack = (
  track: MatchableTrack | null | undefined
): boolean => {
  if (!track) return false
  const uri = String(track?.info?.uri ?? '')
  const source = String(track?.info?.sourceName ?? '').toLowerCase()
  return source === 'spotify' || /open\.spotify\.com/i.test(uri)
}

const primaryArtist = (author: string): string => {
  const first = String(author ?? '')
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i)
    .map((part) => part.trim())
    .find(Boolean)
  return first ?? ''
}

const tokensOf = (value: string): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of normalizeMatchText(stripUploadNoise(value)).split(' ')) {
    if (token.length < 2 || TITLE_NOISE.has(token) || seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

export const titleSimilarity = (
  spotifyTitle: string,
  candidateTitle: string
): number => {
  const wanted = tokensOf(spotifyTitle)
  if (!wanted.length) return 0
  const candidate = new Set(tokensOf(candidateTitle))
  if (!candidate.size) return 0

  let hits = 0
  for (const token of wanted) if (candidate.has(token)) hits++
  return hits / wanted.length
}

export const authorMatches = (
  spotifyAuthor: string,
  candidateAuthor: string
): boolean => {
  const wanted = normalizeMatchText(primaryArtist(spotifyAuthor))
  const candidate = normalizeMatchText(candidateAuthor)
  if (!wanted || !candidate) return false
  if (candidate.includes(wanted) || wanted.includes(candidate)) return true

  const compactWanted = wanted.replace(/\s+/g, '')
  const compactCandidate = candidate.replace(/\s+/g, '')
  if (
    compactWanted.length > 2 &&
    (compactCandidate.includes(compactWanted) ||
      compactWanted.includes(compactCandidate))
  ) {
    return true
  }

  const candidateTokens = new Set(candidate.split(' ').filter(Boolean))
  const wantedTokens = wanted.split(' ').filter(Boolean)
  if (!wantedTokens.length) return false
  let hits = 0
  for (const token of wantedTokens) if (candidateTokens.has(token)) hits++
  return hits / wantedTokens.length >= 0.6
}

const versionsMatch = (spotify: MatchableTrack, candidate: MatchableTrack) => {
  const original = normalizeMatchText(
    `${trackTitle(spotify)} ${trackAuthor(spotify)}`
  )
  const offered = normalizeMatchText(
    `${trackTitle(candidate)} ${trackAuthor(candidate)}`
  )
  for (const pattern of REJECTED_VERSIONS) {
    if (!pattern.test(offered)) continue
    if (!pattern.test(original)) return false
  }
  for (const pattern of VIDEO_MARKERS) {
    if (!pattern.test(offered)) continue
    if (!pattern.test(original)) return false
  }
  return true
}

export const durationsMatch = (
  spotify: MatchableTrack,
  candidate: MatchableTrack
): boolean => {
  const wanted = trackLength(spotify)
  const offered = trackLength(candidate)
  if (wanted <= 0 || offered <= 0) return false
  const tolerance = Math.max(4_000, Math.min(15_000, wanted * 0.06))
  return Math.abs(wanted - offered) <= tolerance
}

export const pickSpotifyMatch = <T extends MatchableTrack>(
  candidates: T[],
  spotify: MatchableTrack
): T | null => {
  const wantedTitle = trackTitle(spotify)
  const wantedAuthor = trackAuthor(spotify)
  if (!wantedTitle || !wantedAuthor) return null

  let best: T | null = null
  let bestScore = 0

  for (const candidate of candidates) {
    if (!candidate || isSpotifyTrack(candidate)) continue
    if (!versionsMatch(spotify, candidate)) continue

    const similarity = titleSimilarity(wantedTitle, trackTitle(candidate))
    if (similarity < 0.6) continue
    if (!authorMatches(wantedAuthor, trackAuthor(candidate))) continue

    const durationBonus = durationsMatch(spotify, candidate) ? 25 : 0
    const haystack = `${trackTitle(candidate)} ${trackAuthor(candidate)}`
    const audioBonus = /\btopic\b|\bofficial\s+audio\b|\baudio\b/i.test(
      haystack
    )
      ? 20
      : 0
    const score = similarity * 100 + 60 + durationBonus + audioBonus

    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }

  return best
}

const searchQuery = (track: MatchableTrack): string => {
  const title = trackTitle(track).trim()
  const artist = primaryArtist(trackAuthor(track)).trim()
  return [title, artist].filter(Boolean).join(' ')
}

export const resolveSpotifyTrack = async <T extends MatchableTrack>({
  aqua,
  track,
  requester,
  timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS
}: {
  aqua: SpotifyResolver<T>
  track: T
  requester: UserLike
  timeoutMs?: number
}): Promise<T | null> => {
  if (!isSpotifyTrack(track)) return null
  const query = searchQuery(track)
  if (!query) return null

  const queries = [query, `${query} audio`]

  for (const source of SEARCH_SOURCES) {
    for (const search of queries) {
      try {
        const result = await withTimeout(
          aqua.resolve({ query: search, requester, source }),
          timeoutMs,
          `Spotify ${source} search`
        )
        const candidates = Array.isArray(result?.tracks) ? result.tracks : []
        if (!candidates.length) continue

        const match = pickSpotifyMatch(candidates, track)
        if (match) return match
      } catch {}
    }
  }

  return null
}

export type SpotifyPlaylistResolution<T extends MatchableTrack> = {
  tracks: T[]
  replaced: number
  attempted: number
  timedOut: boolean
}

export const resolveSpotifyPlaylistTracks = async <T extends MatchableTrack>({
  aqua,
  tracks,
  requester,
  concurrency = SPOTIFY_MATCH_CONCURRENCY,
  totalTimeoutMs = SPOTIFY_MATCH_TOTAL_MS,
  timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS
}: {
  aqua: SpotifyResolver<T>
  tracks: T[]
  requester: UserLike
  concurrency?: number
  totalTimeoutMs?: number
  timeoutMs?: number
}): Promise<SpotifyPlaylistResolution<T>> => {
  const list = Array.isArray(tracks) ? tracks : []
  const resolved: T[] = new Array(list.length)
  const deadline = Date.now() + Math.max(0, totalTimeoutMs)
  let replaced = 0
  let attempted = 0
  let timedOut = false
  let nextIndex = 0

  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), Math.max(1, list.length)) },
    async () => {
      while (true) {
        const index = nextIndex
        nextIndex += 1
        if (index >= list.length) return

        const original = list[index] as T
        if (!isSpotifyTrack(original)) {
          resolved[index] = original
          continue
        }

        if (Date.now() >= deadline) {
          timedOut = true
          resolved[index] = original
          continue
        }

        attempted += 1
        try {
          const match = await resolveSpotifyTrack({
            aqua,
            track: original,
            requester,
            timeoutMs
          })
          if (match) {
            resolved[index] = match
            replaced += 1
          } else {
            resolved[index] = original
          }
        } catch {
          resolved[index] = original
        }
      }
    }
  )

  await Promise.all(workers)

  for (let i = 0; i < list.length; i++) {
    if (resolved[i] === undefined) resolved[i] = list[i] as T
  }

  return { tracks: resolved, replaced, attempted, timedOut }
}
