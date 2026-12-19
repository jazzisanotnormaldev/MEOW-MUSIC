import type { LyricsSearchHints } from '../utils/musiclyrics.ts'

type TrackInfoLike = {
  title?: unknown
  author?: unknown
  artworkUrl?: unknown
  length?: unknown
  isrc?: unknown
  uri?: unknown
}

type TrackLike = {
  title?: unknown
  author?: unknown
  thumbnail?: unknown
  length?: unknown
  uri?: unknown
  info?: TrackInfoLike | null
}

type MatchedLyricsTrack = {
  title?: string | undefined
  author?: string | undefined
  albumArt?: string | undefined
}

const safeText = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : undefined

const stripTrackIndexPrefix = (value: string | undefined) =>
  String(value || '')
    .replace(/^\s*\d+\s*[.)-]\s*/u, '')
    .trim()

const BRACKETED = /[([{][^)\]}]*[)\]}]/gu
const FEATURE_CLAUSE =
  /\s*(?:[([]\s*)?\b(?:feat\.?|ft\.?|featuring)\b[^)\]}]*[)\]}]*/giu
const NOISE_WORDS = [
  'official music video',
  'official music audio',
  'official lyric video',
  'official video',
  'official audio',
  'official visualizer',
  'official visualiser',
  'music video',
  'lyric video',
  'lyrics video',
  'audio only',
  'full song',
  'color coded lyrics',
  'color coded',
  'colour coded',
  'eng sub',
  'sub espanol',
  'sub español',
  'subtitulada',
  'subtitulado',
  'traducida',
  'legendado',
  'video oficial',
  'audio oficial',
  'clip officiel',
  'remastered version',
  'remastered',
  'remaster',
  'explicit',
  'uncensored',
  'official',
  'visualizer',
  'visualiser',
  'performance',
  'high quality',
  'audio',
  'video',
  'lyrics',
  'lyric',
  'hd',
  'hq',
  'uhd',
  '4k',
  '8k',
  'mv',
  'm/v',
  'letra',
  'prod'
]

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const NOISE_SUFFIXES = [...NOISE_WORDS]
  .sort((a, b) => b.length - a.length)
  .map((word) => new RegExp(`(?:^|[\\s\\-–—|:,])${escapeRegExp(word)}$`, 'iu'))

const stripTitleNoise = (value: string | undefined): string => {
  let text = String(value || '')

  const pipeIndex = text.search(/[|｜]/u)
  if (pipeIndex >= 3) text = text.slice(0, pipeIndex)

  text = text.replace(BRACKETED, ' ')
  text = text.replace(FEATURE_CLAUSE, ' ')
  text = text.replace(/\s+/g, ' ').trim()

  let changed = true
  while (changed) {
    changed = false
    for (const pattern of NOISE_SUFFIXES) {
      if (pattern.test(text)) {
        text = text.replace(pattern, '').trim()
        changed = true
      }
    }
  }

  return text.replace(/[\s\-–—|:,]+$/u, '').trim()
}

const CHANNEL_NOISE_TAIL =
  /(\s*[-–—]\s*topic|vevo|official|records|music|channel|tv)$/iu

const humanizeChannelName = (value: string | undefined): string | undefined => {
  const raw = safeText(value)
  if (!raw) return undefined

  let text = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim()
  for (let i = 0; i < 3; i++) {
    const next = text.replace(CHANNEL_NOISE_TAIL, '').trim()
    if (next === text) break
    text = next
  }

  return text || raw
}

const splitArtistTitle = (
  value: string
): { first: string; rest: string } | null => {
  const parts = String(value || '')
    .split(/\s[-–—]\s/u)
    .map((part) => part.trim())
    .filter(Boolean)

  if (parts.length < 2) return null
  return { first: parts[0] as string, rest: parts.slice(1).join(' - ').trim() }
}

const safeNumber = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

const normalize = (value: string | undefined) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const similarity = (left: string | undefined, right: string | undefined) => {
  const a = normalize(left)
  const b = normalize(right)

  if (!a || !b) return 0
  if (a === b) return 1
  if (a.includes(b) || b.includes(a)) return 0.9

  const aTokens = new Set(a.split(' ').filter(Boolean))
  const bTokens = new Set(b.split(' ').filter(Boolean))
  let common = 0

  for (const token of aTokens) if (bTokens.has(token)) common++
  return (2 * common) / (aTokens.size + bTokens.size)
}

const uniqueNonEmpty = (values: Array<string | undefined>): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const text = safeText(value)
    if (!text || text.length < 1) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
  }
  return out
}

export const extractLyricsSearchHints = (
  track: TrackLike | null | undefined
): LyricsSearchHints | undefined => {
  if (!track) return undefined

  const info = track.info ?? undefined
  const rawArtist = safeText(track.author) ?? safeText(info?.author)
  const rawTitle = stripTrackIndexPrefix(
    safeText(track.title) ?? safeText(info?.title)
  )

  const cleanedTitle = stripTitleNoise(rawTitle)
  const channelArtist = humanizeChannelName(rawArtist)

  let title = cleanedTitle
  let artist = channelArtist
  let titleVariants: string[] = uniqueNonEmpty([cleanedTitle])
  let artistVariants: string[] = uniqueNonEmpty([channelArtist, rawArtist])

  const split = cleanedTitle ? splitArtistTitle(cleanedTitle) : null
  if (split) {
    const headScore = similarity(split.first, channelArtist)
    const tailScore = similarity(split.rest, channelArtist)
    const artistFirst = tailScore <= headScore + 0.15

    const songPart = artistFirst ? split.rest : split.first
    const artistPart = artistFirst ? split.first : split.rest

    if (songPart) title = songPart
    if (artistPart) artist = artistPart

    titleVariants = uniqueNonEmpty([songPart, artistPart, cleanedTitle])
    artistVariants = uniqueNonEmpty([
      artistPart,
      channelArtist,
      songPart,
      rawArtist
    ])
  }

  const albumArt = safeText(info?.artworkUrl) ?? safeText(track.thumbnail)
  const durationMs = safeNumber(track.length) ?? safeNumber(info?.length)
  const isrc = safeText(info?.isrc)
  const uri = safeText(info?.uri) ?? safeText(track.uri)

  if (!title && !artist && !albumArt && !durationMs && !isrc && !uri) {
    return undefined
  }

  return {
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
    ...(albumArt ? { albumArt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(isrc ? { isrc } : {}),
    ...(uri ? { uri } : {}),
    ...(titleVariants.length > 1 ? { titleVariants } : {}),
    ...(artistVariants.length > 1 ? { artistVariants } : {})
  }
}

export const buildLyricsQueryFromHints = (
  hints: LyricsSearchHints | undefined
): string => hints?.title || hints?.artist || ''

export const lyricsTrackMatchesHints = (
  hints: LyricsSearchHints | undefined,
  track: MatchedLyricsTrack | undefined
): boolean => {
  if (!hints?.title || !track?.title) return false

  const titleScore = similarity(hints.title, track.title)
  const artistScore =
    hints.artist && track.author ? similarity(hints.artist, track.author) : 1

  return titleScore >= 0.86 && artistScore >= 0.65
}

export const pickLyricsArtwork = (
  searchQuery: string | undefined,
  hints: LyricsSearchHints | undefined,
  track: MatchedLyricsTrack | undefined
): string | undefined => {
  const hintedArt = hints?.albumArt
  if (!hintedArt) return track?.albumArt

  if (!searchQuery?.trim() || lyricsTrackMatchesHints(hints, track)) {
    return hintedArt
  }

  return track?.albumArt ?? hintedArt
}
