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

interface PiperSourceConfig {
  enabled?: boolean

  url?: string

  voice?: string

  speaker?: string | number

  speaker_id?: string | number

  length_scale?: number

  noise_scale?: number

  noise_w_scale?: number
}

interface PiperRequestBody {
  text: string

  voice?: string

  speaker?: string | number

  speaker_id?: string | number

  length_scale?: number

  noise_scale?: number

  noise_w_scale?: number
}

interface PiperTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: null

  isrc: null
}

interface PiperTrackData {
  encoded: string

  info: PiperTrackInfo

  pluginInfo: Record<string, unknown>
}

export default class PiperSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'pipertts.tts.resolve',
      name: 'Piper TTS resolution',
      input: {
        type: 'resolve',
        value: 'Hello world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          author: { op: 'equals', value: 'Piper TTS' },
          sourceName: { op: 'equals', value: 'pipertts' }
        }
      }
    },
    {
      id: 'pipertts.tts.search',
      name: 'Piper TTS Search query (pipertts:)',
      input: {
        type: 'search',
        searchType: 'pipertts',
        value: 'Hello world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          sourceName: { op: 'equals', value: 'pipertts' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly config: PiperSourceConfig

  public readonly searchTerms: string[]

  public readonly patterns: RegExp[]

  public readonly priority: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = this.getConfig()
    this.searchTerms = ['pipertts']
    this.patterns = [/^pipertts:/]
    this.priority = 50
    this.streamCapabilities = {
      protocols: ['https', 'http'],
      formats: ['wav'],
      codecs: ['wav']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private getConfig(): PiperSourceConfig {
    const sourceKey = 'pipertts'
    const rawConfig = this.nodelink.options.sources?.[sourceKey] as
      | PiperSourceConfig
      | undefined

    return {
      enabled: rawConfig?.enabled === true,
      url: typeof rawConfig?.url === 'string' ? rawConfig.url : undefined,
      voice: typeof rawConfig?.voice === 'string' ? rawConfig.voice : undefined,
      speaker:
        typeof rawConfig?.speaker === 'string' ||
        typeof rawConfig?.speaker === 'number'
          ? rawConfig.speaker
          : undefined,
      speaker_id:
        typeof rawConfig?.speaker_id === 'string' ||
        typeof rawConfig?.speaker_id === 'number'
          ? rawConfig.speaker_id
          : undefined,
      length_scale:
        typeof rawConfig?.length_scale === 'number'
          ? rawConfig.length_scale
          : undefined,
      noise_scale:
        typeof rawConfig?.noise_scale === 'number'
          ? rawConfig.noise_scale
          : undefined,
      noise_w_scale:
        typeof rawConfig?.noise_w_scale === 'number'
          ? rawConfig.noise_w_scale
          : undefined
    }
  }

  private buildTitle(text: string): string {
    return text.length > 50 ? `${text.substring(0, 47)}...` : text
  }

  private buildTrack(text: string): PiperTrackData {
    const track: PiperTrackInfo = {
      identifier: text,
      isSeekable: true,
      author: 'Piper TTS',
      length: -1,
      isStream: false,
      position: 0,
      title: this.buildTitle(text),
      uri: `pipertts:${text}`,
      artworkUrl: null,
      isrc: null,
      sourceName: 'pipertts',
      details: []
    }

    return {
      encoded: encodeTrack(track),
      info: track,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  private getRequestText(url: string): string {
    let text = url.startsWith('pipertts:') ? url.slice(9) : url
    if (!text.toLowerCase().endsWith(' tts')) {
      text = `${text} tts`
    }

    return text
  }

  private buildRequestBody(text: string): PiperRequestBody {
    const body: PiperRequestBody = { text }

    if (this.config.voice) {
      body.voice = this.config.voice
    }

    if (this.config.speaker !== undefined) {
      body.speaker = this.config.speaker
    }

    if (this.config.speaker_id !== undefined) {
      body.speaker_id = this.config.speaker_id
    }

    if (this.config.length_scale !== undefined) {
      body.length_scale = this.config.length_scale
    }

    if (this.config.noise_scale !== undefined) {
      body.noise_scale = this.config.noise_scale
    }

    if (this.config.noise_w_scale !== undefined) {
      body.noise_w_scale = this.config.noise_w_scale
    }

    return body
  }

  private getErrorMessage(error: Error | string): string {
    return error instanceof Error ? error.message : error
  }

  public async setup(): Promise<boolean> {
    if (!this.config.enabled) {
      logger('debug', 'Piper', 'Piper TTS source is disabled.')
      return false
    }

    if (!this.config.url) {
      logger(
        'warn',
        'Piper',
        'Piper TTS is enabled but no URL is configured. Source will be disabled.'
      )
      return false
    }

    logger('info', 'Sources', 'Loaded Piper TTS source.')
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    if (!query) {
      return { loadType: 'empty', data: {} }
    }

    const track = this.buildTrack(query)

    return {
      loadType: 'track',
      data: track
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    return this.search(url)
  }

  public async getTrackUrl(track: TrackInfo): Promise<TrackUrlResult> {
    return {
      url: track.uri,
      protocol: 'piper',
      format: 'wav'
    }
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
      `Loading Piper TTS stream for "${decodedTrack.title}"`
    )

    const requestText = this.getRequestText(url)
    const body = this.buildRequestBody(requestText)

    try {
      const response = await makeRequest(this.config.url ?? '', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json'
        },
        streamOnly: true
      })

      if (response.error || !response.stream) {
        throw new Error(
          response.error || 'Failed to get stream, no stream object returned.'
        )
      }

      if (response.statusCode !== 200) {
        throw new Error(`Piper TTS returned status ${response.statusCode}`)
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
                `Piper TTS stream error: ${error.message}`
              )
            }
            return
          }
          stream.emit('finishBuffering')
        }
      )

      return { stream, type: 'wav' }
    } catch (error) {
      const message = this.getErrorMessage(
        error instanceof Error ? error : String(error)
      )

      logger('error', 'Sources', `Failed to load Piper TTS stream: ${message}`)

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
