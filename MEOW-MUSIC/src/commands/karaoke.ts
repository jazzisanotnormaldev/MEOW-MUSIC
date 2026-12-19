import { Cooldown } from '@slipher/cooldown'
import type { Player } from 'aqualink'
import {
  ActionRow,
  Button,
  ButtonStyle,
  Command,
  type CommandContext,
  Container,
  createIntegerOption,
  Declare,
  MessageFlags,
  Middlewares,
  Options,
  Section,
  Separator,
  Spacing,
  TextDisplay,
  Thumbnail
} from 'seyfert'
import { resolvePlayerWithRetry } from '../middlewares/internals.ts'
import {
  estimateTimings,
  fetchPlainLyrics,
  fetchSyncedLyrics
} from '../shared/lrclib.ts'
import {
  buildLyricsQueryFromHints,
  extractLyricsSearchHints
} from '../shared/lyrics.ts'
import { pickBestLyrics } from '../shared/lyricsSelection.ts'
import { musixmatch } from '../shared/musixmatch.ts'
import { isAutoplaySuppressed } from '../shared/playbackIntent.ts'
import { formatDuration, withTimeout } from '../shared/utils.ts'
import { authorizeVoiceControl } from '../shared/voiceAuthorization.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import {
  getMemberVoiceState,
  safeDefer,
  scheduleResponseAutoDelete
} from '../utils/interactions.ts'

const ACCENT_COLOR = '#a855f7'
const ERROR_COLOR = '#e74c3c'

const SESSION_MAX_MS = 6 * 60 * 60 * 1000
const SONG_END_BUFFER_MS = 5000
const AUTO_DELETE_MS = 10_000
const NO_TRACK_GRACE_MS = 30_000
const VOICE_GAP_GRACE_MS = 20_000
const AUTOPLAY_GRACE_MS = 120_000

const MIN_TICK_DELAY_MS = 75
const MAX_TICK_DELAY_MS = 5000
const MIN_EDIT_INTERVAL_MS = 900
const MIN_LINE_TRANSITION_INTERVAL_MS = 100
const PROGRESS_EDIT_INTERVAL_MS = 1500
const PAUSED_POLL_INTERVAL_MS = 750
const SCHEDULER_JITTER_MS = 25
const DEFAULT_LINE_DURATION_MS = 4000

const VIEW_PAST_LINES = 1
const VIEW_NEXT_LINES = 1
const SONG_BAR_SEGMENTS = 16

const HANDOFF_RETRY_MS = 700
const OUTRO_POLL_MS = 1500
const MAX_POSITION_EXTRAPOLATION_MS = 6000
const POSITION_SEEK_JUMP_MS = 2500

const LYRICS_FETCH_TIMEOUT_MS = 15_000

const STALLED_TICK_MS = 60_000

const MESSAGE_GONE_CODES = new Set([10008, 10015, 10065])

const MAX_SYNC_OFFSET_MS = 5000

const SYNC_OFFSET_STEP_MS = 100

const KARAOKE_STOP_ID = 'ignore_karaoke-stop'
const KARAOKE_OFFSET_DOWN_ID = 'ignore_karaoke-offset-down'
const KARAOKE_OFFSET_UP_ID = 'ignore_karaoke-offset-up'
const KARAOKE_BUTTON_IDS = new Set([
  KARAOKE_STOP_ID,
  KARAOKE_OFFSET_DOWN_ID,
  KARAOKE_OFFSET_UP_ID
])

const clampSyncOffset = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.max(
    -MAX_SYNC_OFFSET_MS,
    Math.min(MAX_SYNC_OFFSET_MS, Math.round(value))
  )
}

const DEFAULT_SYNC_OFFSET_MS = clampSyncOffset(
  Number(process.env.KARAOKE_SYNC_OFFSET_MS ?? 0)
)

type KaraokeButtonInteraction = {
  user: { id: string }
  member?: { voice?: unknown } | null
  deferUpdate?: () => Promise<unknown>
  followup?: (payload: { content: string }) => Promise<unknown>
  interaction?: {
    user?: { id?: string | null | undefined }
    replied?: unknown
    deleteMessage?: (messageId: string) => Promise<unknown>
  }
}

const deferKaraokeButton = async (i: KaraokeButtonInteraction) => {
  try {
    await i.deferUpdate?.()
  } catch {}
}

const replyKaraokeButton = async (
  i: KaraokeButtonInteraction,
  content: string
) => {
  try {
    const sent = (await i.followup?.({ content })) as
      | { id?: string }
      | undefined
    if (sent?.id && i.interaction?.deleteMessage) {
      const messageId = sent.id
      const raw = i.interaction
      const timer = setTimeout(() => {
        void Promise.resolve(raw.deleteMessage?.(messageId)).catch(() => {})
      }, 3_000)
      timer.unref?.()
    }
  } catch {}
}

const monotonicNow = () => performance.now()

const NODELINK_LYRICS_TIMEOUT_MS = 8000

type LyricLine = {
  line: string
  timestamp?: number
  range?: { start: number; end?: number }
}

interface KaraokeSession {
  // biome-ignore lint/suspicious/noExplicitAny: Discord message object
  message: any
  lines: LyricLine[]
  player: Player
  updateTimer: NodeJS.Timeout
  timeout: NodeJS.Timeout
  // biome-ignore lint/suspicious/noExplicitAny: collector object
  collector: any
  attachControls?: ((message: KaraokeSession['message']) => boolean) | undefined
  fallbackStartPosition: number
  fallbackStartTime: number
  artist: string
  artworkUrl?: string | undefined
  estimated: boolean
  trackLengthMs: number
  lastEditAt: number
  lastRenderKey: string
  title: string
  uri?: string | undefined
  trackKey: string
  stoppedByUser: boolean
  syncOffsetMs: number
  lastTickAt: number
  scheduleTick?: (delayMs: number, errorCount?: number) => void
  getLivePlayer?: () => Player | undefined
  emptySince?: number | undefined
  disconnectedSince?: number | undefined
  destroyedSince?: number | undefined
  outroSince?: number | undefined
}

interface KaraokeStageDetails {
  artist: string
  artworkUrl?: string | undefined
  title: string
  uri?: string | undefined
  estimated?: boolean | undefined
  lengthMs?: number | undefined
  offsetMs?: number | undefined
}

type KaraokeLyricsResult = {
  lines: LyricLine[]
  track?: { title?: string; author?: string; albumArt?: string }
  estimated?: boolean
}

const _autoDelete = (
  // biome-ignore lint/suspicious/noExplicitAny: Discord message object
  message: any,
  delay = AUTO_DELETE_MS
) => {
  if (!message?.delete) return
  const timer = setTimeout(() => {
    message.delete().catch(() => null)
  }, delay)
  timer.unref?.()
}

const _writeStageMessage = async (
  ctx: CommandContext,
  container: Container
) => {
  const channelId = ctx.channelId
  if (!channelId) return null

  try {
    return await ctx.client.messages.write(channelId, {
      components: [container],
      flags: MessageFlags.IsComponentsV2
    })
  } catch (error) {
    console.warn('[Karaoke] failed to post stage message:', error)
    return null
  }
}

const _divider = () =>
  new Separator().setDivider(true).setSpacing(Spacing.Small)

const _createErrorContainer = (
  message: string,
  lang: string,
  ctx: CommandContext
) => {
  const t = ctx.t.get(lang)
  return new Container()
    .setColor(ERROR_COLOR)
    .addComponents(
      new TextDisplay().setContent(`## [X] ${t.karaoke.error}`),
      _divider(),
      new TextDisplay().setContent(message)
    )
}

const _createEndedContainer = (
  reason: 'stopped' | 'finished' | 'error' | 'changed'
) => {
  const messages = {
    stopped: '🎤 Session stopped. Thanks for singing!',
    finished: '🎬 Track finished. Stage lights down.',
    error: '🎤 The karaoke display has been closed.',
    changed: '🎵 Track changed and no lyrics were found for the next song.'
  }

  return new Container()
    .setColor(ERROR_COLOR)
    .addComponents(
      new TextDisplay().setContent('## 🎤 KARAOKE'),
      _divider(),
      new TextDisplay().setContent(messages[reason])
    )
}

const _lineStartMs = (line: LyricLine): number =>
  line.range?.start ?? line.timestamp ?? 0

const _cleanLyricText = (text: string) => text.replace(/\s+/g, ' ').trim()

const _getTrackKey = (
  track:
    | {
        uri?: string
        identifier?: string
        title?: string
        author?: string
        info?: {
          uri?: string
          identifier?: string
          title?: string
          author?: string
        }
      }
    | null
    | undefined
) => {
  if (!track) return ''
  const uri = track.info?.uri ?? track.uri
  const identifier = track.info?.identifier ?? track.identifier
  const title = track.info?.title ?? track.title
  const author = track.info?.author ?? track.author
  return [uri, identifier, title, author].filter(Boolean).join('|')
}

const _findCurrentLineIndex = (lines: LyricLine[], currentTimeMs: number) => {
  let left = 0
  let right = lines.length - 1
  let result = -1

  while (left <= right) {
    const mid = Math.floor((left + right) / 2)
    const currentLine = lines[mid]
    if (!currentLine) break
    if (_lineStartMs(currentLine) <= currentTimeMs) {
      result = mid
      left = mid + 1
    } else {
      right = mid - 1
    }
  }
  return result
}

const _formatViewportLine = (
  line: LyricLine,
  kind: 'past' | 'current' | 'next'
) => {
  const text = _cleanLyricText(line.line) || '...'
  if (kind === 'current') return `> ## **${text}**`
  return `-# ${text}`
}

const _createSongBar = (positionMs: number, lengthMs: number) => {
  if (!lengthMs || lengthMs <= 0) return '▱'.repeat(SONG_BAR_SEGMENTS)

  const ratio = Math.max(0, Math.min(1, positionMs / lengthMs))
  const cursor = Math.min(
    SONG_BAR_SEGMENTS - 1,
    Math.round(ratio * (SONG_BAR_SEGMENTS - 1))
  )

  return Array.from({ length: SONG_BAR_SEGMENTS }, (_, index) =>
    index === cursor ? '🔘' : index < cursor ? '▰' : '▱'
  ).join('')
}

const _createProgressBlock = (
  currentTimeMs: number,
  segEnd: number,
  lengthMs: number,
  isPaused: boolean
) => {
  const remainingMs = Math.max(0, segEnd - currentTimeMs)
  const nextIn =
    isPaused || remainingMs <= 0
      ? '—'
      : `${Math.max(0.1, remainingMs / 1000).toFixed(1)}s`
  const state = isPaused ? '⏸️ **PAUSED**' : '🟢 **LIVE**'
  const percent =
    lengthMs > 0
      ? Math.min(100, Math.max(0, Math.round((currentTimeMs / lengthMs) * 100)))
      : 0

  return [
    `\`${formatDuration(currentTimeMs)}\` ${_createSongBar(
      currentTimeMs,
      lengthMs
    )} \`${formatDuration(lengthMs)}\``,
    `-# ${state}  •  **${percent}%**  •  next line in ${nextIn}`
  ].join('\n')
}

export const buildKaraokeStage = (
  details: KaraokeStageDetails,
  lines: LyricLine[],
  currentTimeMs: number,
  isPaused: boolean
) => {
  const offsetMs = clampSyncOffset(Number(details.offsetMs ?? 0))

  const offsetDown = new Button()
    .setCustomId(KARAOKE_OFFSET_DOWN_ID)
    .setLabel(`-${SYNC_OFFSET_STEP_MS} ms`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(offsetMs <= -MAX_SYNC_OFFSET_MS)
  const offsetUp = new Button()
    .setCustomId(KARAOKE_OFFSET_UP_ID)
    .setLabel(`+${SYNC_OFFSET_STEP_MS} ms`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(offsetMs >= MAX_SYNC_OFFSET_MS)
  const stopButton = new Button()
    .setCustomId(KARAOKE_STOP_ID)
    .setLabel('Stop')
    .setStyle(ButtonStyle.Danger)
  const controls = new ActionRow().addComponents(
    offsetDown,
    offsetUp,
    stopButton
  )

  const linkedTitle = details.uri
    ? `[${details.title}](${details.uri})`
    : details.title
  const syncBadge = details.estimated ? '≈ estimated sync' : '🎯 synced'
  const offsetBadge =
    offsetMs === 0
      ? '⏱️ offset 0 ms'
      : `⏱️ offset ${offsetMs > 0 ? '+' : ''}${offsetMs} ms (${
          offsetMs > 0 ? 'earlier' : 'later'
        })`
  const headerContent = [
    '## 🎤 **KARAOKE**',
    '-# 🎶 **NOW SINGING**',
    `### ${linkedTitle}`,
    `-# 🎙️ ${details.artist || 'Unknown artist'}  •  ${syncBadge}  •  ${offsetBadge}`
  ].join('\n')

  const header = details.artworkUrl
    ? new Section()
        .addComponents(new TextDisplay().setContent(headerContent))
        .setAccessory(new Thumbnail().setMedia(details.artworkUrl))
    : new TextDisplay().setContent(headerContent)

  const lengthMs = Number(details.lengthMs ?? 0)

  if (!lines.length) {
    return new Container()
      .setColor(ACCENT_COLOR)
      .addComponents(
        header,
        _divider(),
        new TextDisplay().setContent(
          [
            '### 🎵 **Lyrics unavailable**',
            '-# No time-synced lyrics for this track.',
            '-# Sit back, vibe, and enjoy the music.'
          ].join('\n')
        ),
        _divider(),
        controls
      )
  }

  const currentIdx = _findCurrentLineIndex(lines, currentTimeMs)

  if (currentIdx < 0) {
    const firstLine = lines[0]
    const preview = lines.slice(0, Math.min(VIEW_NEXT_LINES + 1, lines.length))
    const previewText = preview
      .map((line) => _formatViewportLine(line, 'next'))
      .join('\n')
    const timeUntil = firstLine ? _lineStartMs(firstLine) - currentTimeMs : 0
    const countdown =
      timeUntil > 0
        ? `## 🎧 **Mic check**\n-# Your first line drops in **${Math.ceil(timeUntil / 1000)}s**`
        : '## 🎧 **Mic check**\n-# Your first line is coming up'

    return new Container()
      .setColor(ACCENT_COLOR)
      .addComponents(
        header,
        _divider(),
        new TextDisplay().setContent(countdown),
        _divider(),
        new TextDisplay().setContent(
          ['-# ⏭️ **FIRST UP**', previewText].join('\n')
        ),
        _divider(),
        controls
      )
  }

  const current = lines[currentIdx]
  if (!current) {
    return new Container()
      .setColor(ACCENT_COLOR)
      .addComponents(new TextDisplay().setContent('...'))
  }

  const next = lines[currentIdx + 1]
  const segEnd = next
    ? _lineStartMs(next)
    : _lineStartMs(current) + DEFAULT_LINE_DURATION_MS

  const pastStart = Math.max(0, currentIdx - VIEW_PAST_LINES)
  const past = lines.slice(pastStart, currentIdx)
  const upcoming = lines.slice(currentIdx + 1, currentIdx + 1 + VIEW_NEXT_LINES)

  const lyricParts: string[] = []

  if (past.length) {
    lyricParts.push(
      past.map((line) => _formatViewportLine(line, 'past')).join('\n')
    )
    lyricParts.push('')
  }

  lyricParts.push(_formatViewportLine(current, 'current'))

  if (upcoming.length) {
    lyricParts.push('')
    lyricParts.push('-# ⏭️ **UP NEXT**')
    lyricParts.push(
      upcoming.map((line) => _formatViewportLine(line, 'next')).join('\n')
    )
  } else if (currentIdx === lines.length - 1) {
    lyricParts.push('')
    lyricParts.push('-# 🎬 **FINAL LINE**  •  bring it home')
  }

  return new Container()
    .setColor(ACCENT_COLOR)
    .addComponents(
      header,
      _divider(),
      new TextDisplay().setContent(lyricParts.join('\n')),
      _divider(),
      new TextDisplay().setContent(
        _createProgressBlock(currentTimeMs, segEnd, lengthMs, isPaused)
      ),
      _divider(),
      controls
    )
}

const _getRenderKey = (
  lines: LyricLine[],
  currentTimeMs: number,
  isPaused: boolean
) => {
  const currentIdx = _findCurrentLineIndex(lines, currentTimeMs)
  if (currentIdx < 0) {
    const firstLine = lines[0]
    const countdown = firstLine
      ? Math.max(0, Math.ceil((_lineStartMs(firstLine) - currentTimeMs) / 1000))
      : 0
    return `pre:${countdown}:${isPaused}`
  }

  const current = lines[currentIdx]
  if (!current) return `empty:${isPaused}`
  return `${currentIdx}:${isPaused}`
}


type NodeLinkLyricsEntry = {
  startTime?: number
  endTime?: number
  text?: string
}

type NodeLinkLyricsProvider = {
  name?: string
  synced?: boolean
  data?: NodeLinkLyricsEntry[]
}

const _looksLikeSeconds = (timestamps: number[], trackLengthMs: number) => {
  if (!timestamps.length) return false
  const max = Math.max(...timestamps)
  if (max <= 0) return false
  if (trackLengthMs > 0) {
    const asMsErr = Math.abs(max - trackLengthMs)
    const asSecEnd = max * 1000
    const asSecErr = Math.abs(asSecEnd - trackLengthMs)
    return asSecEnd <= trackLengthMs * 1.25 && asSecErr < asMsErr
  }
  return max <= 3600
}

const _normalizeTimestamp = (value: number, factor: number) =>
  Number.isFinite(value) ? value * factor : undefined

export const _providerToLines = (
  provider: NodeLinkLyricsProvider,
  trackLengthMs: number
): LyricLine[] => {
  const entries = Array.isArray(provider?.data) ? provider.data : []
  const mapped = entries
    .map((entry) => ({
      text: _cleanLyricText(String(entry?.text ?? '')),
      start: Number(entry?.startTime),
      end: Number(entry?.endTime)
    }))
    .filter((entry) => entry.text.length > 0 && Number.isFinite(entry.start))

  if (!mapped.length) return []

  const factor = _looksLikeSeconds(
    mapped.map((entry) => entry.start),
    trackLengthMs
  )
    ? 1000
    : 1

  return mapped
    .map((entry): LyricLine | null => {
      const start = _normalizeTimestamp(entry.start, factor)
      const end = _normalizeTimestamp(entry.end, factor)
      if (start === undefined) return null
      return {
        line: entry.text,
        timestamp: start,
        ...(end !== undefined && end > start ? { range: { start, end } } : {})
      }
    })
    .filter((line): line is LyricLine => line !== null)
    .sort((a, b) => _lineStartMs(a) - _lineStartMs(b))
}

const _lavaLyricsToLines = (lines: unknown[]): LyricLine[] =>
  lines
    .map((raw): LyricLine | null => {
      const item = raw as {
        line?: unknown
        text?: unknown
        timestamp?: unknown
        time?: unknown
        duration?: unknown
        range?: { start?: unknown; end?: unknown }
      }
      const text = _cleanLyricText(String(item.line ?? item.text ?? ''))
      const start = Number(item.range?.start ?? item.timestamp ?? item.time)
      const endRaw = item.range?.end
      const end =
        endRaw !== undefined
          ? Number(endRaw)
          : item.duration !== undefined
            ? start + Number(item.duration)
            : undefined

      if (!text || !Number.isFinite(start)) return null
      return {
        line: text,
        timestamp: start,
        ...(end !== undefined && Number.isFinite(end) && end > start
          ? { range: { start, end } }
          : {})
      }
    })
    .filter((line): line is LyricLine => line !== null)
    .sort((a, b) => _lineStartMs(a) - _lineStartMs(b))

const _extractNodeLinkLyrics = (
  response: unknown,
  trackLengthMs: number
): LyricLine[] => {
  if (!response || typeof response !== 'object') return []
  const payload = response as Record<string, unknown>

  if (
    Array.isArray(payload.lines) &&
    payload.lines.length &&
    payload.synced !== false
  ) {
    return _lavaLyricsToLines(payload.lines)
  }

  const providers: NodeLinkLyricsProvider[] = []
  if (payload.loadType === 'lyricsMultiple' && Array.isArray(payload.data)) {
    providers.push(...(payload.data as NodeLinkLyricsProvider[]))
  } else if (payload.loadType === 'lyricsSingle' && payload.data) {
    providers.push(payload.data as NodeLinkLyricsProvider)
  } else if (payload.data && typeof payload.data === 'object') {
    const data = payload.data as NodeLinkLyricsProvider
    if (Array.isArray(data.data)) providers.push(data)
  }

  for (const provider of providers) {
    if (provider?.synced === false) continue
    const lines = _providerToLines(provider, trackLengthMs)
    if (lines.length) return lines
  }

  return []
}

const _fetchNodeLinkLyrics = async (
  // biome-ignore lint/suspicious/noExplicitAny: Aqualink player
  player: any,
  // biome-ignore lint/suspicious/noExplicitAny: dynamic track
  currentTrack: any
): Promise<{ lines: LyricLine[] } | null> => {
  if (!player || player.destroyed) return null
  const getLyrics = player.getLyrics
  if (typeof getLyrics !== 'function') return null

  try {
    const trackLengthMs = Number(
      currentTrack?.info?.length ?? currentTrack?.length ?? 0
    )
    const response = await withTimeout(
      Promise.resolve(getLyrics.call(player, { useCurrentTrack: true })),
      NODELINK_LYRICS_TIMEOUT_MS,
      'NodeLink lyrics'
    )
    const lines = _extractNodeLinkLyrics(response, trackLengthMs)

    if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true') {
      console.log(`[Karaoke] NodeLink lyrics lines=${lines.length}`)
    }

    return lines.length ? { lines } : null
  } catch (error) {
    if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true') {
      console.warn(
        '[Karaoke] NodeLink lyrics failed:',
        error instanceof Error ? error.message : error
      )
    }
    return null
  }
}

const _toLyricLines = (raw: LyricLine[]): LyricLine[] =>
  raw
    .map((line) => ({
      ...line,
      line: _cleanLyricText(String(line.line ?? ''))
    }))
    .filter((line) => line.line.length > 0)
    .sort((a, b) => _lineStartMs(a) - _lineStartMs(b))

const _fetchKaraokeLyrics = async (
  // biome-ignore lint/suspicious/noExplicitAny: Aqualink player
  player: any,
  query: string | undefined,
  // biome-ignore lint/suspicious/noExplicitAny: dynamic track
  currentTrack: any
): Promise<KaraokeLyricsResult | null> => {
  const hints = extractLyricsSearchHints(currentTrack)
  const trackLengthMs = Number(
    currentTrack?.info?.length ?? currentTrack?.length ?? 0
  )
  const searchQuery = query?.trim() || buildLyricsQueryFromHints(hints)

  const tasks: Array<Promise<KaraokeLyricsResult | null>> = [
    _fetchNodeLinkLyrics(player, currentTrack)
      .then((result) => (result ? { ...result } : null))
      .catch(() => null),
    fetchSyncedLyrics(hints)
      .then((synced) =>
        synced.length > 1
          ? {
              lines: synced.map((line) => ({
                line: line.text,
                timestamp: line.timeMs,
                ...(line.endMs && line.endMs > line.timeMs
                  ? { range: { start: line.timeMs, end: line.endMs } }
                  : {})
              })),
              estimated: false
            }
          : null
      )
      .catch(() => null)
  ]

  if (searchQuery) {
    tasks.push(
      musixmatch
        .findLyrics(searchQuery, hints)
        .then((result) => {
          const lines = _toLyricLines((result?.lines ?? []) as LyricLine[])
          return lines.length > 1
            ? { lines, track: result?.track, estimated: false }
            : null
        })
        .catch(() => null)
    )
  }

  if (trackLengthMs > 5000) {
    tasks.push(
      fetchPlainLyrics(hints)
        .then((plain) => {
          const estimated = estimateTimings(plain, trackLengthMs)
          return estimated.length > 1
            ? {
                lines: estimated.map((line) => ({
                  line: line.text,
                  timestamp: line.timeMs,
                  range: { start: line.timeMs, end: line.endMs ?? line.timeMs }
                })),
                estimated: true
              }
            : null
        })
        .catch(() => null)
    )
  }

  const settled = await Promise.all(
    tasks.map((task) =>
      withTimeout(task, LYRICS_FETCH_TIMEOUT_MS, 'karaoke lyrics').catch(
        () => null
      )
    )
  )
  const best = pickBestLyrics(settled)

  if (!best) return null

  if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true') {
    console.log(
      `[Karaoke] lyrics lines=${best.lines.length} estimated=${best.estimated === true}`
    )
  }
  return best
}


const positionSamples = new Map<
  string,
  { position: number; at: number; paused: boolean }
>()

const MAX_POSITION_SAMPLES = 200
const rememberPositionSample = (
  trackKey: string,
  sample: { position: number; at: number; paused: boolean }
) => {
  positionSamples.set(trackKey, sample)
  while (positionSamples.size > MAX_POSITION_SAMPLES) {
    const oldest = positionSamples.keys().next().value
    if (!oldest) break
    positionSamples.delete(oldest)
  }
}

export const estimatePlaybackPosition = ({
  trackKey,
  reported,
  isPaused,
  lengthMs,
  now = monotonicNow()
}: {
  trackKey: string
  reported: number | undefined
  isPaused: boolean
  lengthMs: number
  now?: number
}): number | null => {
  const clamp = (value: number) =>
    Math.max(0, lengthMs > 0 ? Math.min(value, lengthMs) : value)

  if (typeof reported !== 'number' || !Number.isFinite(reported)) return null

  const sample = positionSamples.get(trackKey)
  if (!sample || sample.paused !== isPaused) {
    rememberPositionSample(trackKey, {
      position: reported,
      at: now,
      paused: isPaused
    })
    return clamp(reported)
  }

  if (sample.position === reported) {
    if (isPaused) return clamp(sample.position)
    const elapsed = Math.max(
      0,
      Math.min(now - sample.at, MAX_POSITION_EXTRAPOLATION_MS)
    )
    return clamp(sample.position + elapsed)
  }

  if (isPaused) {
    rememberPositionSample(trackKey, {
      position: reported,
      at: now,
      paused: isPaused
    })
    return clamp(reported)
  }

  const predicted =
    sample.position +
    Math.max(0, Math.min(now - sample.at, MAX_POSITION_EXTRAPOLATION_MS))
  const transitMs = predicted - reported
  if (Math.abs(transitMs) > POSITION_SEEK_JUMP_MS) {
    rememberPositionSample(trackKey, {
      position: reported,
      at: now,
      paused: isPaused
    })
    return clamp(reported)
  }

  const anchoredAt = now - Math.max(0, transitMs)
  rememberPositionSample(trackKey, {
    position: reported,
    at: anchoredAt,
    paused: isPaused
  })
  return clamp(reported + Math.max(0, now - anchoredAt))
}


const KaraokeSessionRegistry = {
  cache: new Map<string, KaraokeSession>(),
  MAX_SESSIONS: 100,

  get(guildId: string) {
    return KaraokeSessionRegistry.cache.get(guildId)
  },

  has(guildId: string) {
    const session = KaraokeSessionRegistry.cache.get(guildId)
    if (!session) return false
    return Boolean(session.player?.connected)
  },

  async add(guildId: string, session: KaraokeSession) {
    await KaraokeSessionRegistry.cleanup(guildId, 'error')

    if (
      KaraokeSessionRegistry.cache.size >= KaraokeSessionRegistry.MAX_SESSIONS
    ) {
      const firstKey = KaraokeSessionRegistry.cache.keys().next().value
      if (firstKey) await KaraokeSessionRegistry.cleanup(firstKey, 'error')
    }

    KaraokeSessionRegistry.cache.set(guildId, session)
  },

  async cleanup(
    guildId: string,
    reason: 'stopped' | 'finished' | 'error' | 'changed' = 'error'
  ) {
    const session = KaraokeSessionRegistry.cache.get(guildId)
    if (!session) return

    clearTimeout(session.updateTimer)
    clearTimeout(session.timeout)

    try {
      session.collector?.stop?.('cleanup')
    } catch {}

    KaraokeSessionRegistry.cache.delete(guildId)
    positionSamples.delete(session.trackKey)

    const container = _createEndedContainer(reason)
    try {
      if (reason === 'error') {
        await session.message?.edit?.({ components: [] })
      } else {
        await session.message?.edit?.({
          components: [container],
          flags: MessageFlags.IsComponentsV2
        })
        _autoDelete(session.message, AUTO_DELETE_MS)
      }
    } catch {}
  },

  async cleanupAll() {
    const keys = [...KaraokeSessionRegistry.cache.keys()]
    for (const key of keys) {
      await KaraokeSessionRegistry.cleanup(key, 'error')
    }
    KaraokeSessionRegistry.cache.clear()
    positionSamples.clear()
  }
}

const karaokeHandoffs = new Map<
  string,
  { trackKey: string; promise?: Promise<'continued' | 'ended'> }
>()

const _applySessionTrack = (
  session: KaraokeSession,
  // biome-ignore lint/suspicious/noExplicitAny: dynamic track
  track: any,
  result?: KaraokeLyricsResult
) => {
  session.lines = result?.lines ?? []
  session.trackKey = _getTrackKey(track)
  session.title = String(
    result?.track?.title || track?.title || track?.info?.title || 'Karaoke'
  )
  session.artist = String(
    result?.track?.author ||
      track?.author ||
      track?.info?.author ||
      'Unknown artist'
  )
  session.uri = track?.info?.uri || track?.uri || session.uri || undefined
  session.artworkUrl =
    result?.track?.albumArt ||
    track?.info?.artworkUrl ||
    track?.thumbnail ||
    session.artworkUrl
  session.estimated = result?.estimated === true
  session.trackLengthMs = Number(track?.info?.length ?? track?.length ?? 0) || 0
  session.fallbackStartPosition = 0
  session.fallbackStartTime = monotonicNow()
  session.lastRenderKey = ''
  session.lastEditAt = 0
  session.emptySince = undefined
  session.outroSince = undefined
}

const _armSessionTimeout = (guildId: string, session: KaraokeSession) => {
  clearTimeout(session.timeout)
  session.timeout = setTimeout(() => {
    if (KaraokeSessionRegistry.get(guildId) === session) {
      KaraokeSessionRegistry.cleanup(guildId, 'stopped').catch(() => {})
    }
  }, SESSION_MAX_MS)
  session.timeout.unref?.()
}

const handoffKaraokeSession = async (
  guildId: string,
  // biome-ignore lint/suspicious/noExplicitAny: dynamic track
  track: any
): Promise<'continued' | 'ended' | 'pending'> => {
  const session = KaraokeSessionRegistry.get(guildId)
  if (!session || session.stoppedByUser) return 'ended'

  const trackKey = _getTrackKey(track)
  if (!trackKey) return 'ended'
  if (trackKey === session.trackKey) return 'continued'

  const existing = karaokeHandoffs.get(guildId)
  if (existing?.trackKey === trackKey) return 'pending'

  const entry: { trackKey: string; promise?: Promise<'continued' | 'ended'> } =
    { trackKey }

  const promise = (async (): Promise<'continued' | 'ended'> => {
    try {
      const result = await _fetchKaraokeLyrics(session.player, undefined, track)

      const current = KaraokeSessionRegistry.get(guildId)
      if (!current || current !== session || current.stoppedByUser) {
        return 'ended'
      }

      _applySessionTrack(session, track, result ?? undefined)
      _armSessionTimeout(guildId, session)

      return 'continued'
    } catch (error) {
      console.error('[Karaoke] handoff failed:', error)
      const current = KaraokeSessionRegistry.get(guildId)
      if (!current || current !== session || current.stoppedByUser) {
        return 'ended'
      }
      _applySessionTrack(session, track)
      _armSessionTimeout(guildId, session)
      return 'continued'
    } finally {
      if (karaokeHandoffs.get(guildId) === entry) {
        karaokeHandoffs.delete(guildId)
      }
    }
  })()

  entry.promise = promise
  karaokeHandoffs.set(guildId, entry)
  return promise
}

const KARAOKE_ORPHAN_CLEANUP_INTERVAL = 60_000
const karaokeOrphanTimer = setInterval(() => {
  const now = Date.now()
  for (const [guildId, session] of KaraokeSessionRegistry.cache) {
    if (session.player?.destroyed) {
      session.destroyedSince ??= now
      if (now - session.destroyedSince > VOICE_GAP_GRACE_MS) {
        KaraokeSessionRegistry.cleanup(guildId, 'finished').catch(() => {})
      }
      continue
    }
    session.destroyedSince = undefined

    if (
      !session.player?.connected &&
      session.disconnectedSince !== undefined &&
      now - session.disconnectedSince > VOICE_GAP_GRACE_MS
    ) {
      KaraokeSessionRegistry.cleanup(guildId, 'finished').catch(() => {})
      continue
    }

    if (
      !session.player?.destroyed &&
      now - (session.lastTickAt ?? now) > STALLED_TICK_MS
    ) {
      session.lastTickAt = now
      session.scheduleTick?.(0, 0)
    }
  }
}, KARAOKE_ORPHAN_CLEANUP_INTERVAL)
karaokeOrphanTimer.unref?.()


const options = {
  offset: createIntegerOption({
    description:
      'Lyrics timing offset in ms: + shows lyrics earlier, - shows them later',
    required: false,
    min_value: -MAX_SYNC_OFFSET_MS,
    max_value: MAX_SYNC_OFFSET_MS
  })
}

const _sessionPositionMs = (
  session: KaraokeSession,
  isPaused: boolean
): number => {
  const player = session.player
  const trackLength =
    Number(player?.current?.info?.length ?? session.trackLengthMs) || 0
  const reported = player?.position

  const estimated = estimatePlaybackPosition({
    trackKey: session.trackKey,
    reported: typeof reported === 'number' ? reported : undefined,
    isPaused,
    lengthMs: trackLength
  })
  if (estimated !== null) {
    return Math.max(0, estimated + session.syncOffsetMs)
  }

  if (isPaused) {
    return Math.max(0, session.fallbackStartPosition + session.syncOffsetMs)
  }
  const elapsedMs = monotonicNow() - session.fallbackStartTime
  return Math.max(
    0,
    session.fallbackStartPosition + elapsedMs + session.syncOffsetMs
  )
}

const _renderSessionStage = (
  session: KaraokeSession,
  currentTimeMs: number,
  isPaused: boolean
) =>
  buildKaraokeStage(
    {
      artist: session.artist,
      artworkUrl: session.artworkUrl,
      title: session.title,
      uri: session.uri,
      estimated: session.estimated,
      lengthMs: session.trackLengthMs,
      offsetMs: session.syncOffsetMs
    },
    session.lines,
    currentTimeMs,
    isPaused
  )

@Cooldown.user(60000, { uses: 2 })
@Options(options)
@Declare({
  name: 'karaoke',
  description: 'Start a karaoke session with synced lyrics'
})
@Middlewares(['cooldown', 'checkPlayer', 'checkVoice', 'checkTrack'])
export default class KaraokeCommand extends Command {
  private _getCurrentTimeMs(session: KaraokeSession, isPaused: boolean) {
    return _sessionPositionMs(session, isPaused)
  }

  // biome-ignore lint/suspicious/noExplicitAny: dynamic player
  private _isPlayerPaused(player: any): boolean {
    return player?.paused === true || player?.playing === false
  }

  private _computeNextEditDelayMs(
    session: KaraokeSession,
    currentTimeMs: number,
    isPaused: boolean
  ) {
    if (isPaused) return PAUSED_POLL_INTERVAL_MS

    const lines = session.lines
    if (!lines.length) return 1000

    const idx = _findCurrentLineIndex(lines, currentTimeMs)
    if (idx < 0) {
      const firstLine = lines[0]
      if (!firstLine) return 1000
      const timeUntilFirstLine = _lineStartMs(firstLine) - currentTimeMs
      const countdownBoundary = timeUntilFirstLine % 1000
      return Math.max(
        MIN_TICK_DELAY_MS,
        Math.min(
          MAX_TICK_DELAY_MS,
          Math.min(timeUntilFirstLine, countdownBoundary || 1000) +
            SCHEDULER_JITTER_MS
        )
      )
    }

    const current = lines[idx]
    const next = lines[idx + 1]
    const segStart = current ? _lineStartMs(current) : 0
    const segEnd = next
      ? _lineStartMs(next)
      : segStart + DEFAULT_LINE_DURATION_MS

    if (segEnd <= segStart) return MIN_TICK_DELAY_MS

    const timeToNextLine = Math.max(0, segEnd - currentTimeMs)
    const delay =
      Math.min(timeToNextLine, PROGRESS_EDIT_INTERVAL_MS) + SCHEDULER_JITTER_MS
    return Math.max(MIN_TICK_DELAY_MS, Math.min(MAX_TICK_DELAY_MS, delay))
  }

  private _scheduleNextTick(guildId: string, delayMs: number, errorCount = 0) {
    const session = KaraokeSessionRegistry.get(guildId)
    if (!session) return

    clearTimeout(session.updateTimer)
    session.updateTimer = setTimeout(() => {
      this._tick(guildId, errorCount).catch(() =>
        KaraokeSessionRegistry.cleanup(guildId, 'error')
      )
    }, delayMs)
    session.updateTimer.unref?.()
  }

  private _nudgeSyncOffset(
    guildId: string,
    deltaMs: number
  ): { offset: number; changed: boolean } | null {
    const session = KaraokeSessionRegistry.get(guildId)
    if (!session) return null

    const next = clampSyncOffset(session.syncOffsetMs + deltaMs)
    if (next === session.syncOffsetMs) {
      return { offset: next, changed: false }
    }

    session.syncOffsetMs = next
    session.lastRenderKey = ''
    session.lastEditAt = 0
    this._scheduleNextTick(guildId, 0, 0)
    return { offset: next, changed: true }
  }

  private async _tick(guildId: string, errorCount = 0): Promise<void> {
    const session = KaraokeSessionRegistry.get(guildId)
    if (!session || session.stoppedByUser) {
      await KaraokeSessionRegistry.cleanup(
        guildId,
        session?.stoppedByUser ? 'stopped' : 'error'
      )
      return
    }

    session.lastTickAt = Date.now()

    const livePlayer = session.getLivePlayer?.()
    if (livePlayer && livePlayer !== session.player && !livePlayer.destroyed) {
      session.player = livePlayer
      session.disconnectedSince = undefined
      session.destroyedSince = undefined
    }

    if (session.player.destroyed) {
      session.destroyedSince ??= Date.now()
      if (Date.now() - session.destroyedSince > VOICE_GAP_GRACE_MS) {
        await KaraokeSessionRegistry.cleanup(guildId, 'finished')
        return
      }
      this._scheduleNextTick(guildId, 1000, 0)
      return
    }
    session.destroyedSince = undefined

    if (!session.player.connected) {
      session.disconnectedSince ??= Date.now()
      if (Date.now() - session.disconnectedSince > VOICE_GAP_GRACE_MS) {
        await KaraokeSessionRegistry.cleanup(guildId, 'finished')
        return
      }
      this._scheduleNextTick(guildId, 1000, 0)
      return
    }
    session.disconnectedSince = undefined

    const isPaused = this._isPlayerPaused(session.player)
    const currentTimeMs = this._getCurrentTimeMs(session, isPaused)
    const currentTrackKey = _getTrackKey(session.player.current)
    const queueSize = Number(session.player.queue?.size ?? 0)
    const autoplayOn = session.player.isAutoplayEnabled === true
    const stoppedOnPurpose =
      isAutoplaySuppressed(guildId) && !session.player.playing

    if (!currentTrackKey) {
      if (!stoppedOnPurpose) {
        session.emptySince ??= Date.now()
        const waited = Date.now() - session.emptySince
        if (
          waited < NO_TRACK_GRACE_MS ||
          queueSize > 0 ||
          session.player.playing ||
          (autoplayOn && waited < AUTOPLAY_GRACE_MS)
        ) {
          this._scheduleNextTick(guildId, OUTRO_POLL_MS, 0)
          return
        }
      }
      await KaraokeSessionRegistry.cleanup(guildId, 'finished')
      return
    }
    session.emptySince = undefined

    if (currentTrackKey !== session.trackKey) {
      const outcome = await handoffKaraokeSession(
        guildId,
        session.player.current
      )
      if (outcome === 'continued' || outcome === 'pending') {
        this._scheduleNextTick(
          guildId,
          outcome === 'pending' ? HANDOFF_RETRY_MS : 0,
          0
        )
        return
      }

      if (session.stoppedByUser) {
        await KaraokeSessionRegistry.cleanup(guildId, 'stopped')
      } else if (KaraokeSessionRegistry.get(guildId) === session) {
        this._scheduleNextTick(guildId, OUTRO_POLL_MS, 0)
      }
      return
    }

    if (!session.lines.length) {
      if (session.lastRenderKey !== 'empty') {
        const container = _renderSessionStage(session, currentTimeMs, isPaused)

        try {
          await session.message.edit({
            components: [container],
            flags: MessageFlags.IsComponentsV2
          })
          session.lastEditAt = Date.now()
          session.lastRenderKey = 'empty'
        } catch (error) {
          const err = error as { code?: number }
          if (err.code !== undefined && MESSAGE_GONE_CODES.has(err.code)) {
            await KaraokeSessionRegistry.cleanup(guildId, 'error')
            return
          }
        }
      }

      session.outroSince ??= Date.now()
      const noLyricsWaited = Date.now() - session.outroSince
      if (
        session.player.playing ||
        isPaused ||
        queueSize > 0 ||
        (autoplayOn && noLyricsWaited < AUTOPLAY_GRACE_MS)
      ) {
        this._scheduleNextTick(guildId, OUTRO_POLL_MS, 0)
        return
      }
      await KaraokeSessionRegistry.cleanup(guildId, 'finished')
      return
    }

    const lastLine = session.lines[session.lines.length - 1]
    const lastTimestampMs = lastLine ? _lineStartMs(lastLine) : 0

    if (currentTimeMs > lastTimestampMs + SONG_END_BUFFER_MS) {
      session.outroSince ??= Date.now()
      const outroWaited = Date.now() - session.outroSince
      if (
        !stoppedOnPurpose &&
        (session.player.playing ||
          isPaused ||
          queueSize > 0 ||
          (autoplayOn && outroWaited < AUTOPLAY_GRACE_MS))
      ) {
        this._scheduleNextTick(guildId, OUTRO_POLL_MS, 0)
        return
      }
      await KaraokeSessionRegistry.cleanup(guildId, 'finished')
      return
    }
    session.outroSince = undefined

    const renderKey = _getRenderKey(session.lines, currentTimeMs, isPaused)
    const timeSinceLastEdit = Date.now() - session.lastEditAt
    const isLineTransition =
      renderKey.split(':', 1)[0] !== session.lastRenderKey.split(':', 1)[0]
    const minimumEditInterval = isLineTransition
      ? MIN_LINE_TRANSITION_INTERVAL_MS
      : MIN_EDIT_INTERVAL_MS

    if (renderKey === session.lastRenderKey) {
      this._scheduleNextTick(
        guildId,
        this._computeNextEditDelayMs(session, currentTimeMs, isPaused),
        0
      )
      return
    }

    if (timeSinceLastEdit < minimumEditInterval) {
      this._scheduleNextTick(
        guildId,
        minimumEditInterval - timeSinceLastEdit + SCHEDULER_JITTER_MS,
        0
      )
      return
    }

    const container = _renderSessionStage(session, currentTimeMs, isPaused)

    try {
      await session.message.edit({
        components: [container],
        flags: MessageFlags.IsComponentsV2
      })
      session.lastEditAt = Date.now()
      session.lastRenderKey = renderKey
    } catch (error) {
      const err = error as { code?: number }
      if (err.code !== undefined && MESSAGE_GONE_CODES.has(err.code)) {
        await KaraokeSessionRegistry.cleanup(guildId, 'error')
        return
      }

      if (errorCount < 3) {
        this._scheduleNextTick(guildId, 1000, errorCount + 1)
        return
      }

      await KaraokeSessionRegistry.cleanup(guildId, 'error')
      return
    }

    this._scheduleNextTick(
      guildId,
      this._computeNextEditDelayMs(session, currentTimeMs, isPaused),
      0
    )
  }

  private async _sendErrorAndAutoDelete(
    ctx: CommandContext,
    container: Container
  ) {
    const message = await ctx.editOrReply(
      { components: [container], flags: MessageFlags.IsComponentsV2 },
      true
    )
    _autoDelete(message)
  }

  public override async run(ctx: CommandContext): Promise<void> {
    if (!(await safeDefer(ctx))) return

    const lang = getContextLanguage(ctx)
    const t = ctx.t.get(lang)
    const guildId = ctx.guildId
    if (!guildId) return

    const requestedOffset = (ctx.options as { offset?: number }).offset
    const syncOffsetMs = clampSyncOffset(
      typeof requestedOffset === 'number'
        ? requestedOffset
        : DEFAULT_SYNC_OFFSET_MS
    )

    const player = (await resolvePlayerWithRetry(ctx.client, guildId)) as
      | Player
      | undefined

    if (!player) {
      await this._sendErrorAndAutoDelete(
        ctx,
        _createErrorContainer(t.karaoke.noActivePlayer, lang, ctx)
      )
      return
    }

    const existingSession = KaraokeSessionRegistry.get(guildId)
    if (
      existingSession &&
      (existingSession.player?.connected || typeof requestedOffset === 'number')
    ) {
      if (typeof requestedOffset === 'number') {
        existingSession.syncOffsetMs = syncOffsetMs
        existingSession.player = player
        existingSession.lastRenderKey = ''
        existingSession.lastEditAt = 0
        this._scheduleNextTick(guildId, 0, 0)
        const timing =
          syncOffsetMs === 0
            ? 'exact timing'
            : syncOffsetMs > 0
              ? `${syncOffsetMs} ms earlier`
              : `${Math.abs(syncOffsetMs)} ms later`
        await ctx.editOrReply({
          content: `🎤 Lyrics offset set: **${timing}**.`
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      await this._sendErrorAndAutoDelete(
        ctx,
        _createErrorContainer(t.karaoke.sessionAlreadyActive, lang, ctx)
      )
      return
    }

    await KaraokeSessionRegistry.cleanup(guildId, 'error')

    const result = await _fetchKaraokeLyrics(player, undefined, player.current)
    if (!result) {
      await this._sendErrorAndAutoDelete(
        ctx,
        _createErrorContainer(t.karaoke.noLyricsAvailable, lang, ctx)
      )
      return
    }

    const title = String(
      result.track?.title || player.current?.title || 'Karaoke'
    )
    const artist = String(
      result.track?.author || player.current?.author || 'Unknown artist'
    )
    const artworkUrl =
      result.track?.albumArt ||
      player.current?.info?.artworkUrl ||
      player.current?.thumbnail ||
      undefined
    const uri = player.current?.info?.uri || player.current?.uri || undefined
    const trackLengthMs = Number(
      player.current?.info?.length ?? player.current?.length ?? 0
    )
    const initialPosition = Math.max(
      0,
      Number(player.position ?? 0) + syncOffsetMs
    )
    const isPaused = this._isPlayerPaused(player)
    const initialRenderKey = _getRenderKey(
      result.lines,
      initialPosition,
      isPaused
    )

    const container = buildKaraokeStage(
      {
        artist,
        artworkUrl,
        title,
        uri,
        estimated: result.estimated,
        lengthMs: trackLengthMs,
        offsetMs: syncOffsetMs
      },
      result.lines,
      initialPosition,
      isPaused
    )

    // biome-ignore lint/suspicious/noExplicitAny: channel or webhook message
    let message: any = await _writeStageMessage(ctx, container)
    if (message) {
      const ack = await ctx
        .editOrReply({ content: '🎤 Karaoke started.' }, true)
        .catch(() => null)
      await (ack as { delete?: () => Promise<unknown> } | null)
        ?.delete?.()
        .catch(() => {})
    } else {
      message = await ctx.editOrReply(
        { components: [container], flags: MessageFlags.IsComponentsV2 },
        true
      )
    }
    if (!message) return

    const authorizeStageControl = async (
      i: KaraokeButtonInteraction,
      livePlayer: Player | undefined
    ) => {
      if (!livePlayer) return true

      const memberVoice = await getMemberVoiceState({
        ...i,
        guildId,
        client: ctx.client
      })
      const authorization = authorizeVoiceControl({
        guildId,
        memberId: i.user.id,
        memberChannelId: memberVoice?.channelId ?? null,
        playerChannelId: livePlayer.voiceChannel ?? null,
        hasPlayer: true,
        requirePlayer: true,
        playerDestroyed: livePlayer.destroyed === true
      })
      return authorization.ok
    }

    const adjustOffset = async (
      i: KaraokeButtonInteraction,
      deltaMs: number
    ) => {
      await deferKaraokeButton(i)

      const result = this._nudgeSyncOffset(guildId, deltaMs)
      if (!result) {
        await replyKaraokeButton(i, 'Karaoke is not running anymore.')
        return
      }
      if (!result.changed) {
        const label =
          result.offset > 0 ? `+${result.offset}` : `${result.offset}`
        await replyKaraokeButton(i, `⏱️ Offset is already at ${label} ms.`)
      }
    }

    const registerControls = (target: KaraokeSession['message']) => {
      const collector = target?.createComponentCollector?.({
        filter: (i: { isButton: () => boolean; customId: string }) =>
          i.isButton() && KARAOKE_BUTTON_IDS.has(i.customId),
        onStop: (reason: string, refresh: () => unknown) => {
          if (
            reason === 'idle' &&
            KaraokeSessionRegistry.get(guildId)?.message === target
          ) {
            refresh()
          }
        },
        idle: SESSION_MAX_MS
      })

      if (!collector) return null

      collector.run(KARAOKE_STOP_ID, async (i: KaraokeButtonInteraction) => {
        await deferKaraokeButton(i)

        const session = KaraokeSessionRegistry.get(guildId)
        if (!session) {
          await replyKaraokeButton(i, 'Karaoke is not running anymore.')
          return
        }

        const currentPlayer = ctx.client.aqua.players.get(guildId)

        if (!currentPlayer) {
          session.stoppedByUser = true
          await KaraokeSessionRegistry.cleanup(guildId, 'stopped')
          return
        }

        if (!(await authorizeStageControl(i, currentPlayer))) {
          await replyKaraokeButton(
            i,
            'You must be in the voice channel to stop karaoke.'
          )
          return
        }

        session.stoppedByUser = true
        await KaraokeSessionRegistry.cleanup(guildId, 'stopped')
      })

      collector.run(KARAOKE_OFFSET_DOWN_ID, (i: KaraokeButtonInteraction) =>
        adjustOffset(i, -SYNC_OFFSET_STEP_MS)
      )
      collector.run(KARAOKE_OFFSET_UP_ID, (i: KaraokeButtonInteraction) =>
        adjustOffset(i, SYNC_OFFSET_STEP_MS)
      )

      return collector
    }

    const collector = registerControls(message)
    if (!collector) {
      _autoDelete(message)
      return
    }

    const timeout = setTimeout(() => {}, 0)
    timeout.unref?.()

    await KaraokeSessionRegistry.add(guildId, {
      message,
      lines: result.lines,
      player,
      updateTimer: setTimeout(() => {}, 0),
      timeout,
      collector,
      attachControls: (target) => {
        const next = registerControls(target)
        if (!next) return false
        const liveSession = KaraokeSessionRegistry.get(guildId)
        if (liveSession) {
          liveSession.collector = next
          liveSession.lastRenderKey = ''
          liveSession.lastEditAt = 0
        }
        return true
      },
      fallbackStartPosition: Math.max(0, Number(player.position ?? 0)),
      fallbackStartTime: monotonicNow(),
      artist,
      artworkUrl,
      estimated: result.estimated === true,
      trackLengthMs,
      lastEditAt: Date.now(),
      lastRenderKey: initialRenderKey,
      title,
      uri,
      trackKey: _getTrackKey(player.current),
      stoppedByUser: false,
      syncOffsetMs,
      lastTickAt: Date.now(),
      scheduleTick: (delayMs, errorCount) =>
        this._scheduleNextTick(guildId, delayMs, errorCount ?? 0),
      getLivePlayer: () =>
        ctx.client.aqua.players.get(guildId) as Player | undefined
    })

    const session = KaraokeSessionRegistry.get(guildId)
    if (session) {
      clearTimeout(session.updateTimer)
      _armSessionTimeout(guildId, session)
    }

    this._scheduleNextTick(guildId, 0, 0)
  }
}


export const cleanupKaraokeSession = async (
  guildId: string,
  reason: 'stopped' | 'finished' | 'error' = 'error'
) => {
  await KaraokeSessionRegistry.cleanup(guildId, reason)
}

export const hasKaraokeSession = (guildId: string) =>
  KaraokeSessionRegistry.has(guildId)

export const noteKaraokeVoiceMove = (guildId: string) => {
  const session = KaraokeSessionRegistry.get(guildId)
  if (!session) return
  session.disconnectedSince = undefined
  session.destroyedSince = undefined
  session.emptySince = undefined
}

export const getKaraokeStageChannelId = (guildId: string): string | null => {
  const channelId = KaraokeSessionRegistry.get(guildId)?.message?.channelId
  return channelId ? String(channelId) : null
}

type KaraokeMoveClient = {
  messages?: {
    write?: (
      channelId: string,
      body: { components: unknown[]; flags: number }
    ) => Promise<KaraokeSession['message']>
    delete?: (messageId: string, channelId: string) => Promise<unknown>
  }
}

export const relocateKaraokeStage = async (
  session: KaraokeSession,
  channelId: string,
  client: KaraokeMoveClient | null | undefined
): Promise<'moved' | 'cannot-move'> => {
  const stageChannelId = session.message?.channelId
  if (!stageChannelId) return 'cannot-move'
  if (String(stageChannelId) === channelId) return 'moved'
  if (typeof session.attachControls !== 'function') return 'cannot-move'
  if (typeof client?.messages?.write !== 'function') return 'cannot-move'

  const isPaused =
    session.player?.paused === true || session.player?.playing === false
  const container = _renderSessionStage(
    session,
    _sessionPositionMs(session, isPaused),
    isPaused
  )

  const previousMessage = session.message
  const previousCollector = session.collector

  let message: KaraokeSession['message'] = null
  try {
    message = await client.messages.write(channelId, {
      components: [container],
      flags: MessageFlags.IsComponentsV2
    })
  } catch {
    return 'cannot-move'
  }
  if (!message?.id) return 'cannot-move'

  if (!session.attachControls(message)) {
    try {
      await message.delete?.()
    } catch {}
    return 'cannot-move'
  }

  session.message = message

  try {
    previousCollector?.stop?.('moved')
  } catch {}
  try {
    if (typeof previousMessage?.delete === 'function') {
      await previousMessage.delete()
    } else if (previousMessage?.id) {
      await client.messages.delete?.(
        String(previousMessage.id),
        String(stageChannelId)
      )
    }
  } catch {}

  return 'moved'
}

export const moveKaraokeSession = async (
  guildId: string,
  channelId: string,
  client: KaraokeMoveClient | null | undefined
): Promise<'moved' | 'not-running' | 'cannot-move'> => {
  const session = KaraokeSessionRegistry.get(guildId)
  if (!session) return 'not-running'
  return relocateKaraokeStage(session, channelId, client)
}

export const syncKaraokeSessionTrack = async (
  guildId: string,
  track:
    | {
        uri?: string
        identifier?: string
        title?: string
        author?: string
        info?: {
          uri?: string
          identifier?: string
          title?: string
          author?: string
        }
      }
    | null
    | undefined,
  player?: Player
) => {
  const session = KaraokeSessionRegistry.get(guildId)
  if (session && player) {
    session.player = player
    session.disconnectedSince = undefined
    session.destroyedSince = undefined
    session.emptySince = undefined
  }
  await handoffKaraokeSession(guildId, track)
}

export const cleanupAllKaraokeSessions = async () => {
  await KaraokeSessionRegistry.cleanupAll()
}
