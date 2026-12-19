import crypto from 'node:crypto'
import type { Readable } from 'node:stream'
import { PassThrough } from 'node:stream'
import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  BestMatchCandidate,
  HttpRequestHeaders,
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import {
  encodeTrack,
  getBestMatch,
  http1makeRequest,
  logger
} from '../utils.ts'

const AUDIOMACK_PATTERNS: RegExp[] = [
  /^https?:\/\/(?:www\.)?audiomack\.com\/[^/]+\/song\/[^/]+(?:\?.*)?$/i,
  /^https?:\/\/(?:www\.)?audiomack\.com\/[^/]+\/album\/[^/]+(?:\?.*)?$/i,
  /^https?:\/\/(?:www\.)?audiomack\.com\/[^/]+\/playlist\/[^/]+(?:\?.*)?$/i,
  /^https?:\/\/(?:www\.)?audiomack\.com\/[^/]+(?:\/)?(?:\?.*)?$/i,
  /^https?:\/\/(?:www\.)?audiomack\.com\/search(?:\?.*)?$/i
]

const API_BASE = 'https://api.audiomack.com/v1'
const CONSUMER_KEY = 'audiomack-web'
const CONSUMER_SECRET = 'bd8a07e9f23fbe9d808646b730f89b8e'
const DEFAULT_SECTION = '/search'
const STRICT_URI_RE = /[!'()*]/g

type OAuthParamValue = string | number | boolean

type AudiomackFormat =
  | 'aac'
  | 'flac'
  | 'flv'
  | 'm4a'
  | 'mp3'
  | 'ogg'
  | 'wav'
  | 'webm'

interface AudiomackUploader {
  name?: string | null

  url_slug?: string | null
}

interface AudiomackApiTrack {
  id?: string | number | null

  song_id?: string | number | null

  type?: string | null

  title?: string | null

  artist?: string | null

  duration?: string | number | null

  image?: string | null

  image_base?: string | null

  isrc?: string | null

  uploader?: AudiomackUploader | null

  uploader_url_slug?: string | null

  artist_slug?: string | null

  url_slug?: string | null

  slug?: string | null

  signedUrl?: string | null

  signed_url?: string | null

  url?: string | null

  streamUrl?: string | null

  stream_url?: string | null
}

interface AudiomackCollection {
  id?: string | number | null

  title?: string | null

  image?: string | null

  image_base?: string | null

  tracks?: AudiomackApiTrack[]
}

interface AudiomackApiEnvelope<T> {
  results?: T[] | T | null

  result?: T[] | T | null
}

interface AudiomackTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: string | null
}

interface AudiomackTrackData {
  encoded: string

  info: AudiomackTrackInfo

  pluginInfo: Record<string, unknown>
}

interface AudiomackAdditionalData extends Record<string, unknown> {
  headers?: HttpRequestHeaders

  type?: string

  format?: string
}

interface AudiomackSourceManager {
  searchWithDefault: (query: string) => Promise<SourceResult>

  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>
}

type AudiomackDecodedTrack = TrackInfo & { format?: string }

function strictEncodeURIComponent(value: OAuthParamValue): string {
  return encodeURIComponent(String(value)).replace(
    STRICT_URI_RE,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function buildParamString(params: Record<string, OAuthParamValue>): string {
  return Object.keys(params)
    .sort()
    .map(
      (key) =>
        `${strictEncodeURIComponent(key)}=${strictEncodeURIComponent(params[key] ?? '')}`
    )
    .join('&')
}

function parseJsonBody<T>(body: unknown): T | null {
  if (body === null || body === undefined) {
    return null
  }

  if (Buffer.isBuffer(body)) {
    try {
      return JSON.parse(body.toString('utf8')) as T
    } catch {
      return null
    }
  }

  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as T
    } catch {
      return null
    }
  }

  return body as T
}

function normalizeApiResult<T>(
  json: AudiomackApiEnvelope<T> | T | null
): T | null {
  if (!json) {
    return null
  }

  const envelope = json as AudiomackApiEnvelope<T>
  const data = envelope.results ?? envelope.result ?? json

  if (Array.isArray(data)) {
    return data[0] ?? null
  }

  return (data ?? null) as T | null
}

function getUrlExtension(urlString?: string | null): string {
  if (!urlString) {
    return ''
  }

  try {
    const pathname = new URL(urlString).pathname
    const lastDotIndex = pathname.lastIndexOf('.')
    return lastDotIndex === -1
      ? ''
      : pathname.slice(lastDotIndex + 1).toLowerCase()
  } catch {
    const base = urlString.split('?')[0] ?? ''
    const lastDotIndex = base.lastIndexOf('.')
    return lastDotIndex === -1 ? '' : base.slice(lastDotIndex + 1).toLowerCase()
  }
}

function guessFormatFromUrl(urlString?: string | null): AudiomackFormat {
  const extension = getUrlExtension(urlString)

  if (extension === 'mp4') {
    return 'm4a'
  }

  if (
    extension === 'aac' ||
    extension === 'flac' ||
    extension === 'flv' ||
    extension === 'm4a' ||
    extension === 'mp3' ||
    extension === 'ogg' ||
    extension === 'wav' ||
    extension === 'webm'
  ) {
    return extension
  }

  return 'm4a'
}

function coerceStreamType(typeOrFormat: unknown, urlString: string): string {
  const normalizedType = typeOrFormat ? String(typeOrFormat).toLowerCase() : ''

  if (normalizedType) {
    if (normalizedType.includes('/')) return normalizedType
    if (normalizedType === 'mp3' || normalizedType === 'mpeg') {
      return 'audio/mpeg'
    }

    if (normalizedType === 'm4a' || normalizedType === 'mp4') {
      return 'audio/mp4'
    }

    if (normalizedType === 'aac') return 'audio/aac'
    if (normalizedType === 'ogg') return 'audio/ogg'
    if (normalizedType === 'wav') return 'audio/wav'
    if (normalizedType === 'flac') return 'audio/flac'
    if (normalizedType === 'webm') return 'video/webm'
    if (normalizedType === 'flv') return 'video/x-flv'
    return normalizedType
  }

  const extension = guessFormatFromUrl(urlString)
  if (extension === 'mp3') return 'audio/mpeg'
  if (extension === 'm4a') return 'audio/mp4'
  if (extension === 'aac') return 'audio/aac'
  if (extension === 'ogg') return 'audio/ogg'
  if (extension === 'wav') return 'audio/wav'
  if (extension === 'flac') return 'audio/flac'
  if (extension === 'webm') return 'video/webm'
  if (extension === 'flv') return 'video/x-flv'
  return 'audio/mp4'
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toDurationMilliseconds(duration?: string | number | null): number {
  if (duration === null || duration === undefined || duration === '') {
    return 0
  }

  const numericDuration =
    typeof duration === 'number' ? duration : Number.parseInt(duration, 10)

  return Number.isFinite(numericDuration) ? numericDuration * 1000 : 0
}

function getSectionPath(uri?: string | null): string {
  if (!uri) {
    return DEFAULT_SECTION
  }

  try {
    return new URL(uri).pathname || DEFAULT_SECTION
  } catch {
    return DEFAULT_SECTION
  }
}

export default class AudiomackSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'audiomack.track.resolve',
      name: 'Audiomack Track URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://audiomack.com/the-crowdcontroller/song/90s-old-school-best-rnb-hip-hop-rap-mix'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: {
            op: 'matches',
            value: "90'S OLD SCHOOL BEST RNB HIP HOP RAP MIX"
          },
          author: { op: 'matches', value: 'DJ Amacoz' },
          sourceName: { op: 'equals', value: 'audiomack' }
        }
      }
    },
    {
      id: 'audiomack.album.resolve',
      name: 'Audiomack Album URL resolution',
      input: {
        type: 'resolve',
        value: 'https://audiomack.com/eminem/album/curtain-call-2'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 10 },
        metadata: {
          author: { op: 'matches', value: 'Eminem' }
        }
      }
    },
    {
      id: 'audiomack.playlist.resolve',
      name: 'Audiomack Playlist URL resolution',
      input: {
        type: 'resolve',
        value: 'https://audiomack.com/audiomack-hip-hop/playlist/26'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 5 }
      }
    },
    {
      id: 'audiomack.search.admsearch',
      name: 'Audiomack Search query (admsearch:)',
      input: {
        type: 'search',
        value: 'eminem',
        searchType: 'admsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly searchTerms: string[] = ['admsearch', 'audiomack']

  public readonly patterns: RegExp[] = AUDIOMACK_PATTERNS

  public readonly priority = 40

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp3', 'm4a', 'mp4'],
      codecs: ['mpeg', 'aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded Audiomack source (official public API).')
    return true
  }

  public async search(
    query: string,
    _sourceTerm?: string
  ): Promise<SourceResult> {
    logger('debug', 'Sources', `Searching Audiomack for: "${query}"`)

    try {
      const response = await this.makeSignedRequest(
        'GET',
        `${API_BASE}/search`,
        {
          q: query,
          limit: '20',
          show: 'music',
          sort: 'popular',
          page: '1',
          section: DEFAULT_SECTION
        }
      )

      if (response.error || response.statusCode !== 200 || !response.body) {
        const message =
          response.error ??
          `Audiomack search returned an invalid status: ${response.statusCode}`

        logger('error', 'Sources', `[Audiomack] API search failed: ${message}`)
        return this.createException(message, 'common')
      }

      const json = parseJsonBody<AudiomackApiEnvelope<AudiomackApiTrack>>(
        response.body
      )

      if (!json || !Array.isArray(json.results)) {
        logger('debug', 'Sources', '[Audiomack] No results found in response.')
        return { loadType: 'empty', data: {} }
      }

      const tracks = json.results
        .filter(
          (item): item is AudiomackApiTrack =>
            item.type === 'song' && item.id !== undefined && item.id !== null
        )
        .map((item) => this.buildTrack(item))
        .filter((track): track is AudiomackTrackData => track !== null)

      logger('debug', 'Sources', `[Audiomack] Found ${tracks.length} tracks.`)

      if (tracks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      return { loadType: 'search', data: tracks }
    } catch (error) {
      const message = getErrorMessage(error)
      logger('error', 'Sources', `[Audiomack] search error: ${message}`)
      return this.createException('Failed to search.', 'common')
    }
  }

  public async resolve(queryUrl: string): Promise<SourceResult> {
    let parsedUrl: URL

    try {
      parsedUrl = new URL(queryUrl)
    } catch {
      return this.createException('Invalid Audiomack URL.', 'common')
    }

    const pathParts = parsedUrl.pathname
      .split('/')
      .filter((segment) => segment.length > 0)
    const [artistSlug, resourceType, ...resourceSegments] = pathParts

    if (
      !artistSlug ||
      !resourceType ||
      !['song', 'album', 'playlist'].includes(resourceType) ||
      resourceSegments.length === 0
    ) {
      return this.createException(
        'Only song, album, and playlist URLs are currently supported.',
        'common'
      )
    }

    const slug = resourceSegments.join('/')
    const apiUrl =
      resourceType === 'playlist'
        ? `${API_BASE}/playlist/${artistSlug}/${slug}`
        : `${API_BASE}/music/${resourceType}/${artistSlug}/${slug}`

    try {
      const response = await this.makeSignedRequest('GET', apiUrl, {
        section: parsedUrl.pathname
      })

      if (response.error || response.statusCode !== 200 || !response.body) {
        const message =
          response.error ??
          `Failed to fetch ${resourceType} details from Audiomack API.`

        return this.createException(message, 'common')
      }

      const json = parseJsonBody<
        AudiomackApiEnvelope<AudiomackApiTrack | AudiomackCollection>
      >(response.body)

      if (resourceType === 'song') {
        const song = normalizeApiResult(
          json as AudiomackApiEnvelope<AudiomackApiTrack>
        )

        if (
          !song ||
          (song.id === undefined &&
            song.song_id === undefined &&
            song.id === null &&
            song.song_id === null)
        ) {
          return this.createException(
            'Track not found or invalid response.',
            'common'
          )
        }

        const track = this.buildTrack(song, queryUrl)
        if (!track) {
          return this.createException(
            'Track not found or invalid response.',
            'common'
          )
        }

        return { loadType: 'track', data: track }
      }

      const collection = normalizeApiResult(
        json as AudiomackApiEnvelope<AudiomackCollection>
      )
      const fallbackImage = collection?.image ?? collection?.image_base ?? null
      const rawTracks = collection?.tracks || []
      const tracks = rawTracks
        .map((item) =>
          this.buildTrack(item.image ? item : { ...item, image: fallbackImage })
        )
        .filter((track): track is AudiomackTrackData => track !== null)

      if (tracks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      return {
        loadType: 'playlist',
        data: {
          info: {
            name:
              collection?.title ||
              (resourceType === 'album'
                ? 'Audiomack Album'
                : 'Audiomack Playlist'),
            selectedTrack: 0
          },
          tracks,
          pluginInfo: {}
        }
      }
    } catch (error) {
      return this.createException(
        `Failed to resolve ${resourceType}: ${getErrorMessage(error)}`,
        'common'
      )
    }
  }

  public async getTrackUrl(
    track: TrackInfo
  ): Promise<TrackUrlResult | SourceResult> {
    if (!track.identifier) {
      return this.createException(
        'Track identifier (numeric ID) missing',
        'fault',
        'StreamLink'
      )
    }

    const playUrl = `${API_BASE}/music/play/${track.identifier}`

    try {
      const response = await this.makeSignedRequest('GET', playUrl, {
        environment: 'desktop-web',
        hq: 'true',
        section: getSectionPath(track.uri)
      })

      if (response.error || response.statusCode !== 200 || !response.body) {
        return this.createException(
          response.error ?? 'Failed to get playback URL from Audiomack API',
          'fault',
          'StreamLink'
        )
      }

      const json = parseJsonBody<AudiomackApiEnvelope<AudiomackApiTrack>>(
        response.body
      )
      const data = normalizeApiResult(json)

      if (!data) {
        return this.createException(
          'Invalid response from Audiomack API',
          'fault',
          'StreamLink'
        )
      }

      const streamUrl =
        data.signedUrl ??
        data.signed_url ??
        data.url ??
        data.streamUrl ??
        data.stream_url

      if (!streamUrl) {
        return this.createException(
          'Invalid or missing streaming URL in response',
          'fault',
          'StreamLink'
        )
      }

      return {
        url: streamUrl,
        protocol: 'https',
        format: guessFormatFromUrl(streamUrl)
      }
    } catch (error) {
      logger(
        'warn',
        'Audiomack',
        `Direct stream failed for ${track.title}: ${getErrorMessage(error)}. Falling back to default search.`
      )
    }

    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return this.createException(
        'No source manager is available for fallback resolution.',
        'fault',
        'StreamLink'
      )
    }

    const searchResult = await sourceManager.searchWithDefault(
      `${track.title} ${track.author}`
    )
    const candidates = this.extractSearchCandidates(searchResult)
    const bestMatch = getBestMatch(
      candidates as BestMatchCandidate[],
      track
    ) as AudiomackTrackData | null

    if (!bestMatch) {
      return this.createException(
        'No suitable alternative found.',
        'fault',
        'StreamLink'
      )
    }

    const streamInfo = await sourceManager.getTrackUrl(bestMatch.info)
    return { newTrack: bestMatch, ...streamInfo }
  }

  public async loadStream(
    decodedTrack: AudiomackDecodedTrack,
    url: string,
    _protocol?: string,
    additionalData?: AudiomackAdditionalData
  ): Promise<TrackStreamResult | SourceResult> {
    try {
      const response = await http1makeRequest(url, {
        method: 'GET',
        headers: additionalData?.headers,
        streamOnly: true
      })

      if (response.error || !response.stream) {
        throw new Error(response.error ?? 'Failed to get stream')
      }

      const sourceStream = response.stream as Readable
      const output = new PassThrough()

      const cleanupListeners = (): void => {
        sourceStream.removeListener('error', handleSourceError)
        sourceStream.removeListener('end', handleSourceEnd)
        output.removeListener('close', handleOutputClose)
        output.removeListener('error', handleOutputError)
      }

      const handleSourceError = (error: Error): void => {
        cleanupListeners()
        if (!output.destroyed) {
          output.destroy(error)
        }
      }

      const handleSourceEnd = (): void => {
        output.emit('finishBuffering')
      }

      const handleOutputClose = (): void => {
        cleanupListeners()
        if (!sourceStream.destroyed) {
          sourceStream.destroy()
        }
      }

      const handleOutputError = (): void => {
        cleanupListeners()
        if (!sourceStream.destroyed) {
          sourceStream.destroy()
        }
      }

      sourceStream.once('error', handleSourceError)
      sourceStream.once('end', handleSourceEnd)
      output.once('close', handleOutputClose)
      output.once('error', handleOutputError)

      sourceStream.on('data', (chunk: Buffer) => {
        if (!output.write(chunk)) sourceStream.pause()
      })
      output.on('drain', () => {
        sourceStream.resume()
      })
      sourceStream.on('end', () => {
        if (!output.writableEnded) {
          output.emit('finishBuffering')
          output.end()
        }
      })

      const streamType = coerceStreamType(
        additionalData?.type ?? additionalData?.format ?? decodedTrack.format,
        url
      )

      return { stream: output, type: streamType }
    } catch (error) {
      return this.createException(getErrorMessage(error), 'common')
    }
  }

  private async makeSignedRequest(
    method: string,
    url: string,
    additionalParams: Record<string, OAuthParamValue> = {}
  ): Promise<HttpRequestResult> {
    const params: Record<string, OAuthParamValue> = {
      ...additionalParams,
      oauth_consumer_key: CONSUMER_KEY,
      oauth_nonce: crypto.randomBytes(16).toString('hex'),
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: Math.floor(Date.now() / 1000),
      oauth_version: '1.0'
    }

    const paramString = buildParamString(params)
    const signature = this.generateSignature(
      method,
      url,
      params,
      CONSUMER_SECRET,
      paramString
    )
    const signedUrl = `${url}?${paramString}&oauth_signature=${strictEncodeURIComponent(signature)}`

    return http1makeRequest(signedUrl, { method })
  }

  private generateSignature(
    method: string,
    url: string,
    params: Record<string, OAuthParamValue>,
    secret: string,
    paramString = buildParamString(params)
  ): string {
    const signatureBase = `${method.toUpperCase()}&${strictEncodeURIComponent(url)}&${strictEncodeURIComponent(paramString)}`
    const signingKey = `${strictEncodeURIComponent(secret)}&`

    return crypto
      .createHmac('sha1', signingKey)
      .update(signatureBase)
      .digest('base64')
  }

  private buildTrack(
    item: AudiomackApiTrack,
    queryUrl: string | null = null
  ): AudiomackTrackData | null {
    const rawId = item.id ?? item.song_id
    if (rawId === undefined || rawId === null || rawId === '') {
      return null
    }

    const title = item.title?.trim() || 'Unknown Title'
    const author =
      item.artist?.trim() || item.uploader?.name?.trim() || 'Unknown Artist'
    const artwork = item.image ?? item.image_base ?? null

    let uri = queryUrl
    if (!uri) {
      const uploaderSlug =
        item.uploader?.url_slug ??
        item.uploader_url_slug ??
        item.artist_slug ??
        'unknown'
      const songSlug = item.url_slug ?? item.slug ?? ''
      uri = `https://audiomack.com/${uploaderSlug}/song/${songSlug}`
    }

    const trackInfo: AudiomackTrackInfo = {
      identifier: String(rawId),
      title,
      author,
      length: toDurationMilliseconds(item.duration),
      sourceName: 'audiomack',
      artworkUrl: artwork,
      uri,
      isStream: false,
      isSeekable: true,
      position: 0,
      isrc: item.isrc ?? null,
      details: []
    }

    return {
      encoded: encodeTrack(trackInfo),
      info: trackInfo,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  private getSourceManager(): AudiomackSourceManager | null {
    const sourceManager = this.nodelink.sources as
      | AudiomackSourceManager
      | undefined

    return sourceManager ?? null
  }

  private extractSearchCandidates(result: SourceResult): AudiomackTrackData[] {
    if (result.loadType !== 'search' || !Array.isArray(result.data)) {
      return []
    }

    return result.data.filter((item): item is AudiomackTrackData =>
      this.isTrackData(item)
    )
  }

  private isTrackData(value: unknown): value is AudiomackTrackData {
    if (!value || typeof value !== 'object') {
      return false
    }

    const record = value as {
      encoded?: unknown
      info?: Partial<TrackInfo>
      pluginInfo?: unknown
    }

    return (
      typeof record.encoded === 'string' &&
      typeof record.info?.identifier === 'string' &&
      typeof record.info.title === 'string' &&
      typeof record.info.author === 'string' &&
      typeof record.info.length === 'number' &&
      typeof record.info.uri === 'string' &&
      typeof record.info.sourceName === 'string'
    )
  }

  private createException(
    message: string,
    severity: string,
    cause?: string
  ): SourceResult {
    return {
      loadType: 'error',
      exception: {
        message,
        severity,
        cause
      }
    }
  }
}
