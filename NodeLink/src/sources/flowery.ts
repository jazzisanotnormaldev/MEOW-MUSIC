import { PassThrough, pipeline } from 'node:stream'
import { URL } from 'node:url'
import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, logger, makeRequest } from '../utils.ts'

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

type FloweryVoiceId = string | number

interface FlowerySourceConfig {
  enabled?: boolean

  voice?: string

  translate?: boolean

  silence?: number

  speed?: number

  enforceConfig?: boolean
}

type FloweryOverrideValue = string | number | boolean

interface FloweryUrlOverrides {
  voice?: string

  translate?: FloweryOverrideValue

  silence?: FloweryOverrideValue

  speed?: FloweryOverrideValue
}

interface FloweryVoice {
  id: FloweryVoiceId

  name: string
}

interface FloweryVoicesResponse {
  voices: FloweryVoice[]

  default?: FloweryVoice
}

interface FloweryVoiceCacheEntry {
  voiceMap: Record<string, FloweryVoiceId>

  defaultVoiceId: FloweryVoiceId | null
}

interface FloweryTrackInput {
  identifier: string

  title: string

  uri: string
}

interface FloweryTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: null

  isrc: null
}

interface FloweryTrackData {
  encoded: string

  info: FloweryTrackInfo

  pluginInfo: Record<string, unknown>
}

interface FloweryTrackUrlResult extends TrackUrlResult {
  url: string

  protocol: 'https'

  format: 'mp3'
}

export default class FlowerySource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'flowery.tts.resolve',
      name: 'Flowery TTS URL resolution (ftts://)',
      input: {
        type: 'resolve',
        value: 'ftts://Hello%20world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          author: { op: 'equals', value: 'Flowery TTS' },
          sourceName: { op: 'equals', value: 'flowery' }
        }
      }
    },
    {
      id: 'flowery.tts.search',
      name: 'Flowery TTS Search query (ftts:)',
      input: {
        type: 'search',
        searchType: 'ftts',
        value: 'Hello world'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Hello world' },
          sourceName: { op: 'equals', value: 'flowery' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly config: FlowerySourceConfig

  public readonly searchTerms: string[]

  public readonly patterns: RegExp[]

  public readonly priority: number

  public voiceMap: Map<string, FloweryVoiceId>

  public defaultVoiceId: FloweryVoiceId | null

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = this.getConfig()
    this.searchTerms = ['ftts', 'flowery']
    this.patterns = [/^ftts:\/\//]
    this.priority = 50
    this.voiceMap = new Map<string, FloweryVoiceId>()
    this.defaultVoiceId = null
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp3'],
      codecs: ['mpeg']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private getConfig(): FlowerySourceConfig {
    const sourceKey = 'flowery'
    const rawConfig = this.nodelink.options.sources?.[sourceKey] as
      | FlowerySourceConfig
      | undefined

    return {
      enabled: rawConfig?.enabled === true,
      voice: typeof rawConfig?.voice === 'string' ? rawConfig.voice : undefined,
      translate: rawConfig?.translate === true,
      silence:
        typeof rawConfig?.silence === 'number' ? rawConfig.silence : undefined,
      speed: typeof rawConfig?.speed === 'number' ? rawConfig.speed : undefined,
      enforceConfig: rawConfig?.enforceConfig === true
    }
  }

  private isJsonRecord(value: HttpRequestResult['body']): value is JsonRecord {
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !Buffer.isBuffer(value)
    )
  }

  private getVoice(value: JsonValue | undefined): FloweryVoice | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }

    const voiceRecord = value as { id?: JsonValue; name?: JsonValue }

    const id = voiceRecord.id
    const name = voiceRecord.name
    if (
      (typeof id !== 'string' && typeof id !== 'number') ||
      typeof name !== 'string'
    ) {
      return null
    }

    return { id, name }
  }

  private getVoicesResponse(
    value: HttpRequestResult['body']
  ): FloweryVoicesResponse | null {
    if (!this.isJsonRecord(value)) {
      return null
    }

    const payload = value as {
      voices?: JsonValue
      default?: JsonValue
    }
    const voicesValue = payload.voices
    if (!Array.isArray(voicesValue)) {
      return null
    }

    const voices: FloweryVoice[] = []
    for (const voice of voicesValue) {
      const parsedVoice = this.getVoice(voice)
      if (!parsedVoice) {
        return null
      }

      voices.push(parsedVoice)
    }

    const defaultVoice = this.getVoice(payload.default)

    return {
      voices,
      default: defaultVoice ?? undefined
    }
  }

  private getCachedVoiceEntry(
    value: FloweryVoiceCacheEntry | null
  ): FloweryVoiceCacheEntry | null {
    if (!value) {
      return null
    }

    const voiceMap = value.voiceMap
    if (!voiceMap || typeof voiceMap !== 'object' || Array.isArray(voiceMap)) {
      return null
    }

    const normalizedVoiceMap: Record<string, FloweryVoiceId> = {}
    for (const [name, identifier] of Object.entries(voiceMap)) {
      if (typeof identifier === 'string' || typeof identifier === 'number') {
        normalizedVoiceMap[name] = identifier
      }
    }

    const defaultVoiceId =
      typeof value.defaultVoiceId === 'string' ||
      typeof value.defaultVoiceId === 'number'
        ? value.defaultVoiceId
        : null

    return {
      voiceMap: normalizedVoiceMap,
      defaultVoiceId
    }
  }

  private getErrorMessage(error: Error | string): string {
    return error instanceof Error ? error.message : error
  }

  private buildTitle(text: string): string {
    return text.length > 50 ? `${text.substring(0, 47)}...` : text
  }

  private restoreVoicesFromCache(): boolean {
    const cachedVoices =
      this.nodelink.credentialManager?.get<FloweryVoiceCacheEntry>(
        'flowery_voices'
      ) ?? null
    const parsedCache = this.getCachedVoiceEntry(cachedVoices)

    if (!parsedCache) {
      return false
    }

    this.voiceMap = new Map<string, FloweryVoiceId>(
      Object.entries(parsedCache.voiceMap)
    )
    this.defaultVoiceId = parsedCache.defaultVoiceId

    logger(
      'debug',
      'Flowery',
      `Loaded ${this.voiceMap.size} voices from CredentialManager.`
    )

    return true
  }

  private saveVoiceCache(): void {
    this.nodelink.credentialManager?.set(
      'flowery_voices',
      {
        voiceMap: Object.fromEntries(this.voiceMap),
        defaultVoiceId: this.defaultVoiceId
      },
      24 * 60 * 60 * 1000
    )
  }

  private async fetchVoices(): Promise<void> {
    try {
      if (this.restoreVoicesFromCache()) {
        return
      }

      const voicesEndpoint = 'https://api.flowery.pw/v1/tts/voices'
      const { body, error, statusCode } = await makeRequest(voicesEndpoint, {
        method: 'GET'
      })
      const voicesResponse = this.getVoicesResponse(body)

      if (error || statusCode !== 200 || !voicesResponse) {
        const failureReason =
          error || `Status ${typeof statusCode === 'number' ? statusCode : 0}`
        logger(
          'error',
          'Flowery',
          `Failed to fetch voices from ${voicesEndpoint}: ${failureReason}`
        )
        return
      }

      this.voiceMap.clear()
      for (const voice of voicesResponse.voices) {
        this.voiceMap.set(voice.name.toLowerCase(), voice.id)
      }

      if (voicesResponse.default) {
        this.defaultVoiceId = voicesResponse.default.id
        logger(
          'info',
          'Flowery',
          `Default voice set to: ${voicesResponse.default.name} (${voicesResponse.default.id})`
        )
      } else if (voicesResponse.voices.length > 0) {
        const firstVoice = voicesResponse.voices[0]
        if (firstVoice) {
          this.defaultVoiceId = firstVoice.id
          logger(
            'info',
            'Flowery',
            `Using first available voice as default: ${firstVoice.name} (${firstVoice.id})`
          )
        }
      }

      this.saveVoiceCache()

      logger('debug', 'Flowery', `Fetched ${this.voiceMap.size} voices.`)
    } catch (error) {
      logger(
        'error',
        'Flowery',
        `Exception fetching voices: ${this.getErrorMessage(
          error instanceof Error ? error : String(error)
        )}`
      )
    }
  }

  private buildTrack(trackInput: FloweryTrackInput): FloweryTrackData {
    const track: FloweryTrackInfo = {
      identifier: trackInput.identifier,
      isSeekable: true,
      author: 'Flowery TTS',
      length: -1,
      isStream: false,
      position: 0,
      title: trackInput.title,
      uri: trackInput.uri,
      artworkUrl: null,
      isrc: null,
      sourceName: 'flowery',
      details: []
    }

    return {
      encoded: encodeTrack(track),
      info: track,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  private parseOverrides(query: string): FloweryUrlOverrides {
    const overrides: FloweryUrlOverrides = {}
    const searchParams = new URLSearchParams(query)

    for (const [key, value] of searchParams) {
      if (key === 'voice') {
        overrides.voice = value
      } else if (key === 'translate') {
        overrides.translate = value
      } else if (key === 'silence') {
        overrides.silence = value
      } else if (key === 'speed') {
        overrides.speed = value
      }
    }

    return overrides
  }

  private buildUrl(text: string, overrides: FloweryUrlOverrides = {}): string {
    const enforceConfig = this.config.enforceConfig === true

    let voiceName =
      this.config.voice && this.config.voice.length > 0
        ? this.config.voice
        : 'Salli'
    let translate: FloweryOverrideValue = this.config.translate ?? false
    let silence: FloweryOverrideValue = this.config.silence ?? 0
    let speed: FloweryOverrideValue = this.config.speed ?? 1.0

    if (!enforceConfig) {
      if (overrides.voice) {
        voiceName = overrides.voice
      }

      if (overrides.translate !== undefined) {
        translate = overrides.translate
      }

      if (overrides.silence !== undefined) {
        silence = overrides.silence
      }

      if (overrides.speed !== undefined) {
        speed = overrides.speed
      }
    }

    let voiceId =
      this.voiceMap.get(String(voiceName).toLowerCase()) || this.defaultVoiceId

    if (!voiceId) {
      logger(
        'warn',
        'Flowery',
        `Voice "${voiceName}" not found and no default voice available. Using fallback voice ID.`
      )
      voiceId = 'default'
    }

    const baseUrl = 'https://api.flowery.pw/v1/tts'
    const queryParams = new URLSearchParams({
      voice: String(voiceId),
      text: String(text),
      translate: String(translate),
      silence: String(silence),
      audio_format: 'mp3',
      speed: String(speed)
    })

    return `${baseUrl}?${queryParams.toString()}`
  }

  private forceMp3Url(uri: string): FloweryTrackUrlResult {
    const output: FloweryTrackUrlResult = {
      url: uri,
      protocol: 'https',
      format: 'mp3'
    }

    try {
      const urlObject = new URL(uri)
      urlObject.searchParams.set('audio_format', 'mp3')
      output.url = urlObject.toString()
      return output
    } catch {
      return output
    }
  }

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded Flowery TTS source.')
    await this.fetchVoices()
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
        identifier: `ftts:${query}`
      })

      return { loadType: 'track', data: track }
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

  public async resolve(url: string): Promise<SourceResult> {
    try {
      let text = ''
      let overrides: FloweryUrlOverrides = {}

      if (url.startsWith('ftts://')) {
        const pathAndQuery = url.slice(7)
        const splitIndex = pathAndQuery.indexOf('?')

        if (splitIndex !== -1) {
          text = decodeURIComponent(pathAndQuery.substring(0, splitIndex))
          overrides = this.parseOverrides(
            pathAndQuery.substring(splitIndex + 1)
          )
        } else {
          text = decodeURIComponent(pathAndQuery)
        }
      } else {
        text = url
      }

      if (!text) {
        return { loadType: 'empty', data: {} }
      }

      const apiUrl = this.buildUrl(text, overrides)
      const track = this.buildTrack({
        title: this.buildTitle(text),
        uri: apiUrl,
        identifier: url
      })

      return { loadType: 'track', data: track }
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

  public async getTrackUrl(
    track: TrackInfo,
    _itag?: number,
    forceRefresh = false
  ): Promise<TrackUrlResult> {
    if (!forceRefresh) {
      const cached =
        this.nodelink.trackCacheManager?.get<FloweryTrackUrlResult>(
          'flowery',
          track.identifier
        ) ?? null

      if (cached) {
        return cached
      }
    }

    let uriToUse = track.uri
    try {
      const parsed = new URL(uriToUse)
      if (parsed.origin !== 'https://api.flowery.pw') {
        uriToUse = this.buildUrl(track.title.replace(/^TTS:\s*/, ''))
      }
    } catch {
      uriToUse = this.buildUrl(track.title.replace(/^TTS:\s*/, ''))
    }

    const normalized = this.forceMp3Url(uriToUse)

    try {
      this.nodelink.trackCacheManager?.set(
        'flowery',
        track.identifier,
        normalized
      )
    } catch {
    }

    return normalized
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
      `Loading Flowery TTS stream for "${decodedTrack.title}"`
    )

    const finalUrl = this.forceMp3Url(url).url

    try {
      const parsed = new URL(finalUrl)
      if (parsed.origin !== 'https://api.flowery.pw') {
        throw new Error('Invalid Flowery TTS URL destination.')
      }

      const response = await makeRequest(finalUrl, {
        method: 'GET',
        streamOnly: true,
        headers: {
          'User-Agent': 'NodeLink/FloweryTTS',
          Accept: '*/*'
        }
      })

      if (response.error || !response.stream) {
        throw new Error(
          response.error || 'Failed to get stream, no stream object returned.'
        )
      }

      if (response.statusCode !== 200) {
        throw new Error(`Flowery TTS returned status ${response.statusCode}`)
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
                `Flowery TTS stream error: ${error.message}`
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

      logger(
        'error',
        'Sources',
        `Failed to load Flowery TTS stream: ${message}`
      )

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
