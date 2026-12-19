import type { LyricsSearchHints } from '../utils/musiclyrics.ts'
import { withTimeout } from './utils.ts'

const LRCLIB_BASE = 'https://lrclib.net/api'
const TIMEOUT_MS = 7000
const DURATION_TOLERANCE_MS = 6000
const QUERY_BUDGET_MS = 9_000
const USER_AGENT =
  'MEOW MUSIC (https://github.com/meow-music) NodeLink karaoke bot'

const LRC_TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const OFFSET_TAG = /\[offset:\s*([+-]?\d+)\s*\]/i

export type SyncedLyricLine = {
  text: string
  timeMs: number
  endMs?: number
}

type LrclibRecord = {
  id?: number
  trackName?: string
  artistName?: string
  duration?: number
  instrumental?: boolean
  syncedLyrics?: string | null
  plainLyrics?: string | null
}

const normalize = (value: string | undefined) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const similarity = (a: string | undefined, b: string | undefined) => {
  const left = normalize(a)
  const right = normalize(b)
  if (!left || !right) return 0
  if (left === right) return 1
  if (left.includes(right) || right.includes(left)) return 0.92

  const leftTokens = new Set(left.split(' ').filter(Boolean))
  const rightTokens = new Set(right.split(' ').filter(Boolean))
  let common = 0
  for (const token of leftTokens) if (rightTokens.has(token)) common++
  return (2 * common) / (leftTokens.size + rightTokens.size)
}

export const parseLrc = (raw: string | null | undefined): SyncedLyricLine[] => {
  const text = String(raw ?? '')
  if (!text.trim()) return []

  const offsetMatch = text.match(OFFSET_TAG)
  const offset = offsetMatch?.[1] ? Number(offsetMatch[1]) : 0

  const parsed: SyncedLyricLine[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    LRC_TIME_TAG.lastIndex = 0
    const stamps = [...rawLine.matchAll(LRC_TIME_TAG)]
    if (!stamps.length) continue

    const content = rawLine.replace(LRC_TIME_TAG, '').trim()
    if (!content) continue

    for (const stamp of stamps) {
      const minutes = Number(stamp[1] ?? 0)
      const seconds = Number(stamp[2] ?? 0)
      const fraction = stamp[3] ?? ''
      const fractionMs =
        fraction.length === 3
          ? Number(fraction)
          : fraction.length === 2
            ? Number(fraction) * 10
            : fraction.length === 1
              ? Number(fraction) * 100
              : 0
      const timeMs = minutes * 60_000 + seconds * 1000 + fractionMs - offset
      if (timeMs >= 0) parsed.push({ text: content, timeMs })
    }
  }

  parsed.sort((a, b) => a.timeMs - b.timeMs)

  return parsed.map((line, index) => {
    const next = parsed[index + 1]
    return next ? { ...line, endMs: next.timeMs } : line
  })
}

const SECTION_HEADER_RE = /^\[.*\]$/i
const BARE_SECTION_HEADER_RE =
  /^(?:intro|verse|pre[-\s]?chorus|chorus|post[-\s]?chorus|hook|bridge|refrain|interlude|outro|instrumental)(?:\s+\d+)?[:.]?$/i

export const estimateTimings = (
  raw: string | null | undefined,
  trackLengthMs: number
): SyncedLyricLine[] => {
  const lines = String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(LRC_TIME_TAG, '').trim())
    .filter(Boolean)
    .filter(
      (line) =>
        !SECTION_HEADER_RE.test(line) && !BARE_SECTION_HEADER_RE.test(line)
    )

  if (!lines.length) return []

  const musicStart = Math.min(6000, Math.round(trackLengthMs * 0.05))
  const usable = Math.max(trackLengthMs - musicStart, lines.length * 1000)
  const weights = lines.map((line) => Math.max(10, line.length))
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)

  let cursor = musicStart
  return lines.map((text, index) => {
    const start = cursor
    const slice = Math.floor((usable * (weights[index] ?? 10)) / totalWeight)
    const end = start + slice
    cursor = end
    return { text, timeMs: start, endMs: end }
  })
}

const pickBestRecord = (
  records: LrclibRecord[],
  hints: LyricsSearchHints | undefined
): LrclibRecord | null => {
  if (!records.length) return null

  const targetDurationMs = Number(hints?.durationMs ?? 0)
  let best: LrclibRecord | null = null
  let bestScore = -1

  for (const record of records) {
    if (record.instrumental) continue

    let score = 0
    score += similarity(hints?.title, record.trackName) * 60
    score += similarity(hints?.artist, record.artistName) * 30

    const durationMs = Number(record.duration ?? 0) * 1000
    if (targetDurationMs > 0 && durationMs > 0) {
      const diff = Math.abs(durationMs - targetDurationMs)
      if (diff <= DURATION_TOLERANCE_MS) score += 25
      else if (diff <= 15_000) score += 10
      else if (diff > 45_000) score -= 20
    }

    if (record.syncedLyrics) score += 15

    if (score > bestScore) {
      bestScore = score
      best = record
    }
  }

  return best
}

const requestJson = async (
  url: string,
  label: string,
  timeoutMs = TIMEOUT_MS
): Promise<unknown> => {
  const response = await withTimeout(
    fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json'
      }
    }),
    timeoutMs,
    label
  )

  if (!response.ok) {
    if (response.status === 404 || response.status === 400) return null
    throw new Error(`LRCLIB ${response.status}`)
  }
  return response.json()
}

const requestJsonWithRetry = async (
  url: string,
  label: string
): Promise<unknown> => {
  try {
    return await requestJson(url, label)
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 350))
    return requestJson(url, label).catch(() => null)
  }
}

const uniqueTexts = (values: Array<string | undefined | null>): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
  }
  return out
}

type QueryCandidate = { track: string; artist?: string }

const buildQueryCandidates = (
  hints: LyricsSearchHints | undefined
): QueryCandidate[] => {
  const titles = uniqueTexts([
    hints?.title,
    ...(hints?.titleVariants ?? [])
  ]).slice(0, 2)
  const artists = uniqueTexts([
    hints?.artist,
    ...(hints?.artistVariants ?? [])
  ]).slice(0, 3)

  const out: QueryCandidate[] = []
  for (const track of titles) {
    for (const artist of artists) out.push({ track, artist })
  }
  for (const track of titles) out.push({ track })
  return out
}

const isAcceptable = (
  record: LrclibRecord,
  hints: LyricsSearchHints | undefined,
  strict: boolean
): boolean => {
  if (!record || record.instrumental) return false
  if (!record.syncedLyrics && !record.plainLyrics) return false

  const titleScore = similarity(hints?.title, record.trackName)
  const artistScore = similarity(hints?.artist, record.artistName)

  if (titleScore >= 0.9) return true
  if (titleScore < 0.55) return false
  if (artistScore >= 0.75) return true

  const target = Number(hints?.durationMs ?? 0)
  const found = Number(record.duration ?? 0) * 1000
  if (target > 0 && found > 0) {
    const diff = Math.abs(found - target)
    if (strict ? diff <= 8_000 : diff <= 20_000) return true
  }

  return titleScore >= 0.8
}

const CACHE_TTL_MS = 10 * 60_000
const CACHE_MAX = 300

type CacheEntry<T> = { value: T; expires: number }

const makeCache = <T>() => {
  const map = new Map<string, CacheEntry<T>>()
  return {
    get(key: string): T | undefined {
      const hit = map.get(key)
      if (!hit) return undefined
      if (hit.expires < Date.now()) {
        map.delete(key)
        return undefined
      }
      return hit.value
    },
    set(key: string, value: T): void {
      if (map.size >= CACHE_MAX) {
        const oldest = map.keys().next()
        if (!oldest.done) map.delete(oldest.value)
      }
      map.set(key, { value, expires: Date.now() + CACHE_TTL_MS })
    },
    clear(): void {
      map.clear()
    }
  }
}

const syncedCache = makeCache<SyncedLyricLine[]>()
const plainCache = makeCache<string>()

export const clearLyricsCache = (): void => {
  syncedCache.clear()
  plainCache.clear()
}

const cacheKey = (hints: LyricsSearchHints | undefined): string =>
  [
    String(hints?.title ?? '').toLowerCase(),
    String(hints?.artist ?? '').toLowerCase(),
    String(hints?.durationMs ?? '')
  ].join('|')

export const fetchSyncedLyrics = async (
  hints: LyricsSearchHints | undefined
): Promise<SyncedLyricLine[]> => {
  const title = hints?.title?.trim()
  if (!title) return []

  const key = cacheKey(hints)
  const cached = syncedCache.get(key)
  if (cached) return cached

  const durationSec = hints?.durationMs
    ? Math.round(Number(hints.durationMs) / 1000)
    : undefined

  const candidates = buildQueryCandidates(hints)
  const urls: Array<{ url: string; strict: boolean }> = []

  for (const candidate of candidates.slice(0, 2)) {
    if (durationSec) {
      const withDuration = new URLSearchParams()
      withDuration.set('track_name', candidate.track)
      if (candidate.artist) withDuration.set('artist_name', candidate.artist)
      withDuration.set('duration', String(durationSec))
      urls.push({
        url: `${LRCLIB_BASE}/get?${withDuration.toString()}`,
        strict: true
      })
    }

    const plainGet = new URLSearchParams()
    plainGet.set('track_name', candidate.track)
    if (candidate.artist) plainGet.set('artist_name', candidate.artist)
    urls.push({
      url: `${LRCLIB_BASE}/get?${plainGet.toString()}`,
      strict: true
    })
  }

  for (const candidate of candidates.slice(0, 3)) {
    const query = new URLSearchParams()
    query.set('track_name', candidate.track)
    if (candidate.artist) query.set('artist_name', candidate.artist)
    urls.push({
      url: `${LRCLIB_BASE}/search?${query.toString()}`,
      strict: false
    })
  }

  urls.push({
    url: `${LRCLIB_BASE}/search?q=${encodeURIComponent(title)}`,
    strict: false
  })

  const debug =
    (process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true'
  const deadline = Date.now() + QUERY_BUDGET_MS

  for (const { url, strict } of urls) {
    if (Date.now() > deadline) break
    try {
      const payload = await requestJsonWithRetry(url, 'LRCLIB')
      if (!payload) continue

      const records = Array.isArray(payload)
        ? (payload as LrclibRecord[])
        : [payload as LrclibRecord]

      const usable = records.filter((record) =>
        isAcceptable(record, hints, strict)
      )
      const record = pickBestRecord(usable, hints)
      if (!record) continue

      const synced = parseLrc(record.syncedLyrics)
      if (synced.length > 1) {
        if (debug) {
          console.log(
            `[Karaoke] LRCLIB synced lines=${synced.length} track="${record.trackName}" artist="${record.artistName}"`
          )
        }
        syncedCache.set(key, synced)
        return synced
      }
    } catch (error) {
      if (debug) {
        console.warn(
          '[Karaoke] LRCLIB failed:',
          error instanceof Error ? error.message : error
        )
      }
    }
  }

  return []
}

const fetchLyricsOvh = async (
  hints: LyricsSearchHints | undefined,
  title: string,
  artist: string | undefined
): Promise<string> => {
  if (!artist) return ''

  const artists = uniqueTexts([artist, ...(hints?.artistVariants ?? [])]).slice(
    0,
    2
  )
  const titles = uniqueTexts([title, ...(hints?.titleVariants ?? [])]).slice(
    0,
    2
  )

  for (const candidateArtist of artists) {
    for (const candidateTitle of titles) {
      const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(
        candidateArtist
      )}/${encodeURIComponent(candidateTitle)}`
      try {
        const payload = (await requestJson(url, 'lyrics.ovh', 5_000)) as {
          lyrics?: unknown
        } | null
        const lyrics = typeof payload?.lyrics === 'string' ? payload.lyrics : ''
        if (lyrics.trim().length > 40) return lyrics
      } catch {
      }
    }
  }

  return ''
}

export const fetchPlainLyrics = async (
  hints: LyricsSearchHints | undefined
): Promise<string> => {
  const title = hints?.title?.trim()
  if (!title) return ''

  const key = cacheKey(hints)
  const cached = plainCache.get(key)
  if (cached) return cached

  const candidates = buildQueryCandidates(hints)
  const urls: string[] = []

  for (const candidate of candidates.slice(0, 3)) {
    const search = new URLSearchParams({ track_name: candidate.track })
    if (candidate.artist) search.set('artist_name', candidate.artist)
    urls.push(`${LRCLIB_BASE}/search?${search.toString()}`)
  }

  urls.push(`${LRCLIB_BASE}/search?q=${encodeURIComponent(title)}`)

  const deadline = Date.now() + QUERY_BUDGET_MS
  for (const url of urls) {
    if (Date.now() > deadline) break
    try {
      const payload = await requestJsonWithRetry(url, 'LRCLIB plain')
      if (!payload) continue
      const records = Array.isArray(payload)
        ? (payload as LrclibRecord[])
        : [payload as LrclibRecord]

      const record = pickBestRecord(
        records.filter((item) => isAcceptable(item, hints, false)),
        hints
      )
      if (!record) continue

      const plain = record.plainLyrics || ''
      if (plain.trim()) {
        if (
          (process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true'
        ) {
          console.log('[Karaoke] LRCLIB plain lyrics found')
        }
        plainCache.set(key, plain)
        return plain
      }
    } catch {
    }
  }

  const fallback = await fetchLyricsOvh(hints, title, hints?.artist)
  if (fallback) {
    if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true') {
      console.log('[Karaoke] lyrics.ovh plain lyrics found')
    }
    plainCache.set(key, fallback)
  }
  return fallback
}
