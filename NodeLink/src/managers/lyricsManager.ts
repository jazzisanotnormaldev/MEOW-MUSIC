import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { alignLyrics } from '../modules/lyricsAligner.ts'
import {
  enrichTemporalMetadata,
  getLyricsQualityTier,
  type LyricsTiming
} from '../modules/lyricsTiming.ts'
import type { NodelinkConfig } from '../typings/config/config.types.ts'
import type { SourceResult } from '../typings/sources/source.types.ts'
import { logger } from '../utils.ts'

export interface DecodedTrack {
  info?: TrackInfoLike
}

export interface TrackInfoLike {
  sourceName?: string
  uri?: string
  title?: string
  author?: string
  length?: number
  isrc?: string | null
  identifier?: string
  albumName?: string
}

export type LyricsRequestType = 'lyrics' | 'onlyCaptions'

export interface LyricsLine {
  text: string
  time: number
  duration: number
  words?: Array<Record<string, unknown>>
  kind?: 'lyric' | 'instrumental'
  section?: string
  isBackground?: boolean
  agent?: string

  alternatives?: Array<{
    kind: 'translation' | 'romanization'
    text: string
    language?: string
  }>
}

export interface LyricsData {
  name?: string
  synced?: boolean
  lines?: LyricsLine[]

  lyricsfile?: string
  provider?: string
  kind?: 'lyrics' | 'captions'
  timing?: LyricsTiming
  introEndMs?: number
  outroStartMs?: number
  attribution?: {
    name: string
    url: string
    submitter?: { name: string; url: string }
  }
}

export interface LyricsErrorData {
  message: string
  severity: string
}

export type LyricsLoadResult =
  | { loadType: 'lyrics'; data: LyricsData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: LyricsErrorData }

export interface LyricsManagerContext {
  options: NodelinkConfig
  sources?: {
    resolve: (uri: string) => Promise<SourceResult>
  } | null
  proxyManager?: {
    getBestProxy: (
      sourceName: string
    ) =>
      | { target?: { url: string; username?: string; password?: string } }
      | undefined
    report?: (proxyUrl: string, success: boolean, statusCode: number) => void
  }
}

export interface LyricsSourceInstance {
  setup: () => Promise<boolean>
  getLyrics: (
    trackInfo: TrackInfoLike,
    language?: string
  ) => Promise<LyricsLoadResult>
}

type LyricsSourceConstructor = new (
  nodelink: LyricsManagerContext
) => LyricsSourceInstance

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const isTrackInfoLike = (value: unknown): value is TrackInfoLike =>
  typeof value === 'object' && value !== null

const getTrackInfoFromResolve = (
  result: SourceResult,
  fallback: TrackInfoLike
): TrackInfoLike => {
  if (result.loadType === 'error') return fallback

  const data = result.data
  if (!isTrackInfoLike(data)) return fallback

  const maybeInfo = (data as { info?: unknown }).info
  if (isTrackInfoLike(maybeInfo)) return maybeInfo

  return data as TrackInfoLike
}

const isLyricsSourceEnabled = (
  lyricsConfig: Record<string, unknown> | undefined,
  sourceName: string
): boolean => {
  const sourceConfig = lyricsConfig?.[sourceName]
  if (typeof sourceConfig !== 'object' || sourceConfig === null) return false

  const enabled = (sourceConfig as { enabled?: unknown }).enabled
  return enabled === true
}

export default class LyricsManager {
  nodelink: LyricsManagerContext
  lyricsSources: Map<string, LyricsSourceInstance>

  constructor(nodelink: LyricsManagerContext) {
    this.nodelink = nodelink
    this.lyricsSources = new Map()
  }

  async loadFolder(): Promise<void> {
    const __filename = fileURLToPath(import.meta.url)
    const __dirname = path.dirname(__filename)
    const lyricsDir = path.join(__dirname, '../lyrics')

    this.lyricsSources.clear()

    try {
      await fs.access(lyricsDir)
      const files = await fs.readdir(lyricsDir)
      const jsFiles = files.filter(
        (f) => f.endsWith('.js') || f.endsWith('.ts')
      )
      const toLoad = jsFiles.filter((f) => {
        const name = path.basename(f, path.extname(f))
        return isLyricsSourceEnabled(this.nodelink.options?.lyrics, name)
      })

      await Promise.all(
        toLoad.map(async (file) => {
          const name = path.basename(file, path.extname(file))
          const filePath = path.join(lyricsDir, file)
          const fileUrl = new URL(`file://${filePath.replace(/\\/g, '/')}`)
          const importedModule = (await import(fileUrl.href)) as {
            default?: LyricsSourceConstructor
          }
          const Mod = importedModule.default

          if (typeof Mod !== 'function') {
            logger(
              'warn',
              'Lyrics',
              `Invalid lyrics source module export for: ${name}`
            )
            return
          }

          const instance = new Mod(this.nodelink)
          if (await instance.setup()) {
            this.lyricsSources.set(name, instance)
            logger('info', 'Lyrics', `Loaded lyrics source: ${name}`)
          } else {
            logger(
              'error',
              'Lyrics',
              `Failed setup for lyrics source: ${name}; source not available.`
            )
          }
        })
      )
    } catch {
      logger(
        'info',
        'Lyrics',
        `Lyrics directory not found, creating at: ${lyricsDir}`
      )
      await fs.mkdir(lyricsDir, { recursive: true })
    }
  }

  private async _fetchFrom(
    source: LyricsSourceInstance,
    name: string | undefined,
    trackInfo: TrackInfoLike,
    language?: string
  ): Promise<LyricsLoadResult> {
    try {
      return await source.getLyrics(trackInfo, language)
    } catch (e) {
      const message = getErrorMessage(e)
      logger('warn', 'Lyrics', `Lyrics source ${name} threw: ${message}`)
      return { loadType: 'error', data: { message, severity: 'fault' } }
    }
  }

  async loadLyrics(
    decodedTrack: DecodedTrack | null | undefined,
    language?: string,
    skipTrackSource = false,
    requestedSource?: string,
    type: LyricsRequestType = 'lyrics'
  ): Promise<LyricsLoadResult> {
    if (!decodedTrack?.info?.sourceName || !decodedTrack.info?.uri) {
      logger(
        'warn',
        'Lyrics',
        'Invalid track object provided to loadLyrics',
        decodedTrack
      )
      return {
        loadType: 'error',
        data: { message: 'Invalid track object provided.', severity: 'common' }
      }
    }

    logger(
      'debug',
      'Lyrics',
      `Loading lyrics for track: ${decodedTrack.info.title}`
    )

    if (!this.nodelink.sources?.resolve) {
      logger(
        'warn',
        'Lyrics',
        'Source manager is unavailable for lyrics loading'
      )
      return {
        loadType: 'error',
        data: {
          message: 'Source manager is unavailable.',
          severity: 'fault'
        }
      }
    }

    const reliableTrackData = await this.nodelink.sources.resolve(
      decodedTrack.info.uri
    )

    if (reliableTrackData.loadType !== 'track') {
      logger(
        'warn',
        'Lyrics',
        `Could not re-fetch track information for ${decodedTrack.info.title}, using the provided track information instead.`
      )
    }

    const trackInfo =
      reliableTrackData.loadType === 'track'
        ? getTrackInfoFromResolve(reliableTrackData, decodedTrack.info)
        : decodedTrack.info

    if (requestedSource?.trim()) {
      const requestedName = requestedSource.trim().toLowerCase()
      const requestedLyricsSource = this.lyricsSources.get(requestedName)
      if (!requestedLyricsSource) {
        logger(
          'warn',
          'Lyrics',
          `Requested lyrics source is not available: ${requestedName}`
        )
        return {
          loadType: 'error',
          data: {
            message: `Lyrics source '${requestedName}' is not available.`,
            severity: 'common'
          }
        }
      }

      logger(
        'debug',
        'Lyrics',
        `Loading lyrics from ${requestedName} for ${trackInfo?.title || 'Unknown Title'}.`
      )
      const requestedLyrics = await this._fetchFrom(
        requestedLyricsSource,
        requestedName,
        trackInfo,
        language
      )
      if (requestedLyrics?.loadType === 'lyrics') {
        requestedLyrics.data.provider = requestedName
        enrichTemporalMetadata(requestedLyrics.data, trackInfo.length)
      }
      return requestedLyrics
    }

    const sourceName = trackInfo.sourceName
    const lyricsSource = sourceName
      ? this.lyricsSources.get(sourceName)
      : undefined
    const isYouTube = sourceName === 'youtube' || sourceName === 'ytmusic'

    if (type === 'onlyCaptions') {
      if (!lyricsSource || skipTrackSource) {
        return { loadType: 'empty', data: {} }
      }
      const captions = await this._fetchFrom(
        lyricsSource,
        sourceName,
        trackInfo,
        language
      )
      if (captions?.loadType === 'lyrics') {
        captions.data.provider = sourceName
        captions.data.kind = 'captions'
        enrichTemporalMetadata(captions.data, trackInfo.length)
      }
      return captions
    }

    let youtubeCaptions: LyricsLoadResult | null = null
    let lastError: LyricsLoadResult | null = null
    let sawEmpty = false

    if (lyricsSource && !skipTrackSource) {
      if (isYouTube) {
        try {
          const result = await lyricsSource.getLyrics(trackInfo, language)
          if (result && result.loadType === 'lyrics') {
            youtubeCaptions = result
          }
        } catch (e) {
          logger(
            'warn',
            'Lyrics',
            `Failed to fetch YouTube captions for alignment: ${getErrorMessage(e)}`
          )
        }
      } else {
        const lyrics = await this._fetchFrom(
          lyricsSource,
          sourceName,
          trackInfo,
          language
        )
        if (lyrics?.loadType === 'lyrics') {
          lyrics.data.provider = sourceName
          lyrics.data.kind = 'lyrics'
          enrichTemporalMetadata(lyrics.data, trackInfo.length)
          return lyrics
        }

        if (lyrics?.loadType === 'error') {
          lastError = lyrics
        } else {
          sawEmpty = true
        }
      }
    }

    const sources = new Set([
      ...(this.nodelink.options.lyrics?.preferredSources ?? []),
      ...this.lyricsSources.keys()
    ])

    let bestCandidate: {
      result: Extract<LyricsLoadResult, { loadType: 'lyrics' }>
      name: string
      tier: number
    } | null = null

    for (const name of sources) {
      const source = this.lyricsSources.get(name)
      if (!source || name === sourceName) continue

      logger(
        'debug',
        'Lyrics',
        `Trying lyrics source ${name} for ${trackInfo?.title || 'Unknown Title'}.`
      )
      const lyrics = await this._fetchFrom(source, name, trackInfo, language)

      if (lyrics?.loadType === 'error') {
        lastError = lyrics
        continue
      }

      if (lyrics?.loadType === 'lyrics') {
        const tier = getLyricsQualityTier(lyrics)
        if (tier > 0 && (!bestCandidate || tier > bestCandidate.tier)) {
          bestCandidate = { result: lyrics, name, tier }
        }
        if (tier === 0) sawEmpty = true
        if (tier === 3) {
          break
        }
        continue
      }

      sawEmpty = true
    }

    if (bestCandidate) {
      const { result: lyrics, name } = bestCandidate
      if (
        isYouTube &&
        youtubeCaptions?.loadType === 'lyrics' &&
        lyrics.data.synced &&
        Array.isArray(lyrics.data.lines) &&
        Array.isArray(youtubeCaptions.data.lines)
      ) {
        try {
          logger(
            'debug',
            'Lyrics',
            `Aligning ${name} lyrics with YouTube timing...`
          )
          const alignedLines = alignLyrics(
            lyrics.data.lines,
            youtubeCaptions.data
          )
          lyrics.data.lines = alignedLines
        } catch (alignErr) {
          logger(
            'warn',
            'Lyrics',
            `Failed to align lyrics: ${getErrorMessage(alignErr)}`
          )
        }
      }

      lyrics.data.provider = name
      lyrics.data.kind = 'lyrics'
      enrichTemporalMetadata(lyrics.data, trackInfo.length)
      return lyrics
    }

    if (isYouTube && youtubeCaptions?.loadType === 'lyrics') {
      youtubeCaptions.data.provider = sourceName
      youtubeCaptions.data.kind = 'captions'
      enrichTemporalMetadata(youtubeCaptions.data, trackInfo.length)
      return youtubeCaptions
    }

    if (lastError && !sawEmpty) {
      return lastError
    }

    logger(
      'debug',
      'Lyrics',
      `No lyrics found for ${trackInfo?.title || 'Unknown Track'}`
    )
    return { loadType: 'empty', data: {} }
  }
}
