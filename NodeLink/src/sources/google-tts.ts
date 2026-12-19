import { PassThrough, pipeline } from 'node:stream'
import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type { TrackEncodeInput } from '../typings/utils.types.ts'
import { encodeTrack, logger, makeRequest } from '../utils.ts'

interface GoogleTtsSourceConfig {
  enabled?: boolean

  language?: string
}

interface GoogleTtsTrackInput {
  identifier: string

  title: string

  uri: string
}

interface GoogleTtsTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: null

  isrc: null
}

interface GoogleTtsTrackData {
  encoded: string

  info: GoogleTtsTrackInfo

  pluginInfo: Record<string, unknown>
}

interface GoogleTtsTrackUrlResult extends TrackUrlResult {
  url: string

  protocol: 'https'

  format: 'mp3'
}

export default class GoogleTTSSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'googletts.tts.resolve',
      name: 'Google TTS resolution',
      input: {
        type: 'resolve',
        value: 'Hello world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          author: { op: 'equals', value: 'Google TTS' },
          sourceName: { op: 'equals', value: 'google-tts' }
        }
      }
    },
    {
      id: 'googletts.tts.search',
      name: 'Google TTS Search query (gtts:)',
      input: {
        type: 'search',
        searchType: 'gtts',
        value: 'Hello world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          sourceName: { op: 'equals', value: 'google-tts' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly config: GoogleTtsSourceConfig

  public readonly language: string

  public readonly searchTerms: string[]

  public readonly baseUrl: string

  public readonly priority: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = this.getConfig()
    this.language = this.config.language ?? 'en-US'
    this.searchTerms = ['gtts', 'speak', 'tts']
    this.baseUrl = 'https://translate.google.com'
    this.priority = 50
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp3'],
      codecs: ['mpeg']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private getConfig(): GoogleTtsSourceConfig {
    const sourceKey = 'google-tts'
    const rawConfig = this.nodelink.options.sources?.[sourceKey] as
      | GoogleTtsSourceConfig
      | undefined

    return {
      enabled: rawConfig?.enabled === true,
      language:
        typeof rawConfig?.language === 'string' && rawConfig.language.length > 0
          ? rawConfig.language
          : undefined
    }
  }

  private getErrorMessage(error: Error | string): string {
    return error instanceof Error ? error.message : error
  }

  private buildTitle(text: string): string {
    const visibleText = text.length > 50 ? `${text.substring(0, 47)}...` : text
    return `TTS: ${visibleText}`
  }

  private buildUrl(text: string): string {
    const queryParams = new URLSearchParams({
      ie: 'UTF-8',
      q: text,
      tl: this.language,
      total: '1',
      idx: '0',
      textlen: String(text.length),
      client: 'gtx'
    })

    return `${this.baseUrl}/translate_tts?${queryParams.toString()}`
  }

  private buildTrack(trackInput: GoogleTtsTrackInput): GoogleTtsTrackData {
    const track: GoogleTtsTrackInfo = {
      identifier: trackInput.identifier,
      isSeekable: true,
      author: 'Google TTS',
      length: -1,
      isStream: false,
      position: 0,
      title: trackInput.title,
      uri: trackInput.uri,
      artworkUrl: null,
      isrc: null,
      sourceName: 'google-tts',
      details: []
    }

    return {
      encoded: encodeTrack(track),
      info: track,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded Google TTS source.')
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    if (!query) {
      return { loadType: 'empty', data: {} }
    }

    try {
      const url = this.buildUrl(query)
      const track = this.buildTrack({
        title: this.buildTitle(query),
        uri: url,
        identifier: `gtts:${query}`
      })

      return {
        loadType: 'track',
        data: track
      }
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message: this.getErrorMessage(
            error instanceof Error ? error : String(error)
          ),
          severity: 'fault',
          cause: 'Exception'
        }
      }
    }
  }

  public async resolve(query: string): Promise<SourceResult> {
    return this.search(query)
  }

  public async getTrackUrl(
    track: TrackInfo,
    _itag?: number,
    forceRefresh = false
  ): Promise<TrackUrlResult> {
    if (!forceRefresh) {
      const cached =
        this.nodelink.trackCacheManager?.get<GoogleTtsTrackUrlResult>(
          'google-tts',
          track.identifier
        ) ?? null

      if (cached) {
        return cached
      }
    }

    let url = track.uri
    if (track.identifier?.startsWith('gtts:')) {
      url = this.buildUrl(track.identifier.slice(5))
    } else {
      try {
        const parsed = new URL(track.uri)
        if (
          parsed.hostname !== 'translate.google.com' ||
          parsed.pathname !== '/translate_tts'
        ) {
          url = this.buildUrl(track.title.replace(/^TTS:\s*/, ''))
        }
      } catch {
        url = this.buildUrl(track.title.replace(/^TTS:\s*/, ''))
      }
    }

    const result: GoogleTtsTrackUrlResult = {
      url,
      protocol: 'https',
      format: 'mp3'
    }

    try {
      this.nodelink.trackCacheManager?.set(
        'google-tts',
        track.identifier,
        result
      )
    } catch {
    }

    return result
  }

  public async loadStream(
    decodedTrack: TrackInfo,
    url: string,
    _protocol?: string,
    _additionalData?: Record<string, object | string | number | boolean | null>
  ): Promise<TrackStreamResult | SourceResult> {
    logger(
      'debug',
      'Sources',
      `Loading Google TTS stream for "${decodedTrack.title}"`
    )

    try {
      const parsed = new URL(url)
      if (
        parsed.hostname !== 'translate.google.com' ||
        parsed.pathname !== '/translate_tts'
      ) {
        throw new Error('Invalid Google TTS URL destination.')
      }

      const response = await makeRequest(url, {
        method: 'GET',
        streamOnly: true,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36'
        }
      })

      if (response.error || !response.stream) {
        throw new Error(
          response.error || 'Failed to get stream, no stream object returned.'
        )
      }

      if (response.statusCode !== 200) {
        throw new Error(`Google TTS returned status ${response.statusCode}`)
      }

      const stream = new PassThrough()
      stream.once('close', () => {
        ;(response.stream as { destroy?: () => void }).destroy?.()
      })

      pipeline(
        response.stream,
        stream,
        (error: NodeJS.ErrnoException | null) => {
          if (error) {
            if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
              logger(
                'error',
                'Sources',
                `Google TTS stream error: ${error.message}`
              )
            }
            return
          }
          stream.emit('finishBuffering')
        }
      )

      return { stream }
    } catch (error) {
      const message = this.getErrorMessage(
        error instanceof Error ? error : String(error)
      )

      logger('error', 'Sources', `Failed to load Google TTS stream: ${message}`)

      return {
        loadType: 'error',
        exception: {
          message,
          severity: 'common',
          cause: 'Upstream'
        }
      }
    }
  }
}
