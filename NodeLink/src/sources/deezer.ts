import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { PassThrough, type Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import BlowfishCBC from '../decrypters/blowfish-cbc.ts'
import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type {
  SourceTestCase,
  SourceTestStreamSpec,
  SourceTestVariant,
  SourceTestVariantResult,
  SourceVariantHandler
} from '../typings/sources/test.types.ts'
import type {
  BestMatchCandidate,
  HttpRequestHeaders,
  HttpRequestResult,
  HttpResponseHeaders,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import {
  encodeTrack,
  getBestMatch,
  logger,
  makeRequest
} from '../utils.ts'

const IV = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7])

const ISRC_REGEX = /^(?:isrc:)?([A-Z]{2}-?[A-Z0-9]{3}-?\d{2}-?\d{5})$/i

const CREDENTIAL_TTL_MS = 24 * 60 * 60 * 1000

const TRACK_CACHE_TTL_MS = 4 * 60 * 60 * 1000

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

type DeezerSearchType = 'track' | 'album' | 'playlist' | 'artist'

type DeezerTrackFormat = 'flac' | 'mp3'

interface DeezerRuntimeOptions {
  maxSearchResults?: number

  maxAlbumPlaylistLength?: number
  search?: {
    maxResults?: number
  }
  playback?: {
    maxPlaylistLength?: number
  }

  sources?: {
    deezer?: {
      arl?: string

      decryptionKey?: string
    }
  }
}

interface DeezerApiError {
  code?: number

  message?: string
}

interface DeezerParsedContentRange {
  start: number
  end: number
  total: number | null
  length: number
}

interface DeezerArtistSummary {
  id?: number | string

  name?: string

  picture_xl?: string | null

  picture_big?: string | null

  picture_medium?: string | null
}

interface DeezerAlbumSummary {
  id?: number | string

  title?: string

  cover_xl?: string | null

  cover_big?: string | null

  cover_medium?: string | null
}

interface DeezerEntity {
  id?: number | string

  type?: string

  readable?: boolean

  title?: string

  name?: string

  duration?: number | string

  link?: string

  isrc?: string | null

  preview?: string | null

  tracklist?: string

  nb_tracks?: number

  cover_xl?: string | null

  cover_big?: string | null

  cover_medium?: string | null

  picture?: string | null

  picture_xl?: string | null

  picture_big?: string | null

  picture_medium?: string | null

  error?: DeezerApiError

  album?: DeezerAlbumSummary | null

  artist?: DeezerArtistSummary | null

  user?: { name?: string | null } | null

  creator?: { name?: string | null } | null
}

interface DeezerListResponse<T> {
  total?: number

  data?: T[]

  error?: DeezerApiError
}

interface DeezerUserDataResponse {
  results?: {
    checkForm?: string

    USER?: {
      OPTIONS?: {
        license_token?: string
      }
    }
  }
}

interface DeezerRecommendationItem {
  SNG_ID?: number | string

  ART_NAME?: string

  DURATION?: number

  SNG_TITLE?: string

  ALB_PICTURE?: string

  ISRC?: string | null
}

interface DeezerGatewayListResponse<T> {
  results?: {
    data?: T[]
  }

  error?: JsonRecord | string[] | string | null
}

interface DeezerGatewayTrackData extends Record<string, JsonValue | undefined> {
  SNG_ID?: number | string

  TRACK_TOKEN?: string

  FILESIZE?: number | string

  DURATION?: number | string

  startTime?: number
}

interface DeezerMediaResponse {
  data?: Array<{
    media?: Array<{
      format?: string

      sources?: Array<{ url?: string }>
    }>
  }>
}

interface DeezerTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: string | null
}

interface DeezerTrackPluginInfo {
  [x: string]: unknown
  type?: 'album' | 'artist' | 'playlist' | 'recommendations'

  trackCount?: number | null

  albumName?: string

  albumUrl?: string

  artistUrl?: string

  artistArtworkUrl?: string

  previewUrl?: string
}

interface DeezerTrackData extends BestMatchCandidate {
  encoded: string

  info: DeezerTrackInfo

  pluginInfo: DeezerTrackPluginInfo | Record<string, unknown>
}

interface DeezerPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo: DeezerTrackPluginInfo | Record<string, unknown>

  tracks: DeezerTrackData[]
}

interface DeezerTrackUrlSuccess extends TrackUrlResult {
  url: string

  protocol: 'https'

  format: DeezerTrackFormat

  additionalData: DeezerGatewayTrackData
}

interface DeezerSourceManager {
  search: (sourceTerm: string, query: string) => Promise<SourceResult>

  searchWithDefault: (query: string) => Promise<SourceResult>

  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>
}

export default class DeezerSource implements SourceVariantHandler {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'deezer.track.resolve',
      name: 'Deezer Track URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.deezer.com/track/138547415'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Creep' },
          author: { op: 'matches', value: 'Radiohead' },
          isrc: { op: 'matches', value: 'GBAYE9200070' },
          sourceName: { op: 'equals', value: 'deezer' }
        }
      }
    },
    {
      id: 'deezer.album.resolve',
      name: 'Deezer Album URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.deezer.com/album/302127'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 10 },
        metadata: {
          author: { op: 'matches', value: 'Daft Punk' }
        }
      }
    },
    {
      id: 'deezer.playlist.resolve',
      name: 'Deezer Playlist URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.deezer.com/playlist/908622995'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 20 }
      }
    },
    {
      id: 'deezer.search.dzsearch',
      name: 'Deezer Search query (dzsearch:)',
      input: {
        type: 'search',
        value: 'Radiohead Creep',
        searchType: 'dzsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Creep' }
        },
        stream: {
          required: true,
          download: { mode: 'window', maxDurationMs: 5000, maxBytes: 131072 },
          minBytes: 8192,
          validFormats: [{ container: 'MP3', codec: 'MP3' }]
        }
      },
      matrix: {
        variants: [
          {
            id: 'stream',
            label: 'Deezer Audio Stream'
          }
        ]
      }
    },
    {
      id: 'deezer.search.dzisrc',
      name: 'Deezer ISRC search (dzisrc:)',
      input: {
        type: 'search',
        value: 'GBAYE9200070',
        searchType: 'dzisrc'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          isrc: { op: 'matches', value: 'GBAYE9200070' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  private readonly config: DeezerRuntimeOptions

  public readonly searchTerms = ['dzsearch', 'dzisrc']

  public readonly recommendationTerm = ['dzrec']

  public readonly patterns: RegExp[] = [
    /^https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]+(?:-[a-z]+)?\/)?(track|album|playlist|artist)\/(\d+)(?:\?.*)?$/,
    /^https?:\/\/link\.deezer\.com\/s\/([a-zA-Z0-9]+)/
  ]

  public readonly priority = 80

  public readonly isVolProtectedSupport = false

  private cookie: string | null = null

  private csrfToken: string | null = null

  private licenseToken: string | null = null

  private setupPromise: Promise<boolean> | null = null

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = nodelink.options as DeezerRuntimeOptions
    this.streamCapabilities = {
      encryptedStream: true,
      heavyByDefault: true,
      protocols: ['https'],
      formats: ['mp3', 'flac'],
      codecs: ['mpeg', 'flac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    if (this.setupPromise) return this.setupPromise

    const currentSetup = this.performSetup()
    this.setupPromise = currentSetup

    try {
      return await currentSetup
    } finally {
      if (this.setupPromise === currentSetup) {
        this.setupPromise = null
      }
    }
  }

  public async search(
    query: string,
    sourceTerm?: string,
    searchType = 'track'
  ): Promise<SourceResult> {
    if (sourceTerm && this.recommendationTerm.includes(sourceTerm)) {
      return this.getRecommendations(query)
    }

    const isrc = this.extractIsrc(query)
    if (isrc) {
      try {
        const track = await this.fetchTrackByIsrc(isrc)
        const builtTrack = track ? this.buildTrack(track) : null
        return builtTrack
          ? { loadType: 'search', data: [builtTrack] }
          : { loadType: 'empty', data: {} }
      } catch (error) {
        logger(
          'warn',
          'Deezer',
          `ISRC lookup failed for ${isrc}: ${this.getErrorMessage(error)}`
        )
        return { loadType: 'empty', data: {} }
      }
    }

    const effectiveSearchType = this.isSearchType(searchType)
      ? searchType
      : 'track'
    const { body, error } = await makeRequest(
      `https://api.deezer.com/2.0/search/${effectiveSearchType}?q=${encodeURIComponent(query)}`,
      { method: 'GET' }
    )
    const response = this.getJsonBody<DeezerListResponse<DeezerEntity>>(body)

    if (error || response?.error) {
      return this.createException(
        error ?? response?.error?.message ?? 'Failed to search Deezer.',
        'common'
      )
    }

    const items = Array.isArray(response?.data)
      ? response.data.slice(0, this.getMaxSearchResults())
      : []

    if ((response?.total ?? items.length) === 0 || items.length === 0) {
      return { loadType: 'empty', data: {} }
    }

    const results: DeezerTrackData[] = []
    if (effectiveSearchType === 'track') {
      for (const item of items) {
        if (item.type === 'track' && item.readable !== false) {
          const track = this.buildTrack(item)
          if (track) results.push(track)
        }
      }
    } else {
      for (const item of items) {
        const track = this.buildMetadataTrack(item, effectiveSearchType)
        if (track) results.push(track)
      }
    }

    return results.length > 0
      ? { loadType: 'search', data: results }
      : { loadType: 'empty', data: {} }
  }

  public async getRecommendations(query: string): Promise<SourceResult> {
    if (!this.cookie || !this.csrfToken) {
      return this.createException(
        'Deezer gateway credentials are not available.',
        'fault'
      )
    }

    try {
      let method: 'song.getSearchTrackMix' | 'song.getSmartRadio' =
        'song.getSearchTrackMix'
      let payload: Record<string, string> = {
        sng_id: query,
        start_with_input_track: 'true'
      }

      if (query.startsWith('artist=')) {
        const artistId = query.slice('artist='.length).trim()
        if (!artistId) return { loadType: 'empty', data: {} }
        method = 'song.getSmartRadio'
        payload = { art_id: artistId }
      } else if (query.startsWith('track=')) {
        const trackId = query.slice('track='.length).trim()
        if (!trackId) return { loadType: 'empty', data: {} }
        payload = { sng_id: trackId, start_with_input_track: 'true' }
      } else if (!/^\d+$/.test(query)) {
        const searchResult = await this.search(query, 'dzsearch', 'track')
        const tracks = this.extractTrackData(searchResult)
        const firstTrack = tracks[0]
        if (!firstTrack) return { loadType: 'empty', data: {} }
        payload = {
          sng_id: firstTrack.info.identifier,
          start_with_input_track: 'true'
        }
      }

      const { body, error } = await makeRequest(
        `https://www.deezer.com/ajax/gw-light.php?method=${method}&input=3&api_version=1.0&api_token=${this.csrfToken}`,
        {
          method: 'POST',
          headers: { Cookie: this.cookie },
          body: payload,
          disableBodyCompression: true
        }
      )
      const response =
        this.getJsonBody<DeezerGatewayListResponse<DeezerRecommendationItem>>(
          body
        )

      if (error) return this.createException(error, 'fault')

      const items = response?.results?.data
      if (!Array.isArray(items) || items.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const tracks = items
        .map((item) => this.buildRecommendationTrack(item))
        .filter((track): track is DeezerTrackData => track !== null)

      if (tracks.length === 0) return { loadType: 'empty', data: {} }

      const playlist: DeezerPlaylistData = {
        info: { name: 'Deezer Recommendations', selectedTrack: 0 },
        pluginInfo: { type: 'recommendations' },
        tracks
      }

      return { loadType: 'playlist', data: playlist }
    } catch (error) {
      return this.createException(this.getErrorMessage(error), 'fault')
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    if (url.includes('link.deezer.com')) {
      const response = await makeRequest(url, { method: 'GET' })
      const resolvedBody = this.getTextBody(response.body)
      const match = resolvedBody?.match(
        /\/(track|album|playlist|artist)\/(\d+)/
      )

      if (!match) return { loadType: 'empty', data: {} }
      return this.resolve(`https://www.deezer.com/${match[1]}/${match[2]}`)
    }

    const match = this.patterns[0]?.exec(url)
    if (!match) return { loadType: 'empty', data: {} }

    const type = match[1]
    const id = match[2]
    if (!type || !id || !this.isSearchType(type)) {
      return { loadType: 'empty', data: {} }
    }
    const { body, error } = await makeRequest(
      `https://api.deezer.com/2.0/${type}/${id}`,
      { method: 'GET' }
    )
    const entity = this.getJsonBody<DeezerEntity>(body)

    if (error || entity?.error) {
      if (entity?.error?.code === 800) {
        return { loadType: 'empty', data: {} }
      }

      return this.createException(
        error ?? entity?.error?.message ?? 'Failed to resolve Deezer URL.',
        'fault'
      )
    }

    if (!entity) return { loadType: 'empty', data: {} }

    switch (type) {
      case 'track': {
        const track = this.buildTrack(entity)
        return track
          ? { loadType: 'track', data: track }
          : { loadType: 'empty', data: {} }
      }
      case 'album':
      case 'playlist': {
        if (!entity.tracklist) {
          return this.createException(
            'Could not fetch playlist tracks.',
            'common'
          )
        }

        const { body: tracksBody, error: tracksError } = await makeRequest(
          `${entity.tracklist}?limit=${this.getMaxCollectionLength(1000)}`,
          { method: 'GET' }
        )
        const tracksResponse =
          this.getJsonBody<DeezerListResponse<DeezerEntity>>(tracksBody)

        if (
          tracksError ||
          !Array.isArray(tracksResponse?.data) ||
          tracksResponse.data.length === 0
        ) {
          return this.createException(
            tracksError ?? 'Could not fetch playlist tracks.',
            'common'
          )
        }

        const trackArtworkFallback =
          type === 'album'
            ? (entity.cover_xl ??
              entity.cover_big ??
              entity.cover_medium ??
              null)
            : null
        const author =
          type === 'album'
            ? entity.artist?.name?.trim() || ''
            : entity.creator?.name?.trim() || entity.user?.name?.trim() || ''
        const thumbnail =
          entity.cover_xl ||
          entity.cover_big ||
          entity.cover_medium ||
          entity.picture_xl ||
          entity.picture_big ||
          entity.picture_medium ||
          entity.picture ||
          ''
        const tracks = tracksResponse.data
          .map((item) => this.buildTrack(item, trackArtworkFallback))
          .filter((track): track is DeezerTrackData => track !== null)

        if (tracks.length === 0) return { loadType: 'empty', data: {} }

        return {
          loadType: 'playlist',
          data: {
            info: {
              name: entity.title ?? 'Unknown Deezer Collection',
              selectedTrack: 0
            },
            pluginInfo: {
              type,
              identifier: String(id),
              url: entity.link ?? `https://www.deezer.com/${type}/${id}`,
              artworkUrl: thumbnail,
              author,
              authorUrl: (entity.creator as any)?.link ?? (entity.artist as any)?.link ?? null,
              isAlbum: type === 'album',
              createdAt: (entity as any).release_date ?? null,
              totalTracks: entity.nb_tracks ?? tracks.length,
              isPartial: (entity.nb_tracks ?? tracks.length) > tracks.length
            },
            tracks
          } satisfies DeezerPlaylistData
        }
      }
      case 'artist': {
        const { body: topTracksBody, error: topTracksError } =
          await makeRequest(
            `https://api.deezer.com/2.0/artist/${id}/top?limit=${this.getMaxCollectionLength(25)}`,
            { method: 'GET' }
          )
        const topTracksResponse =
          this.getJsonBody<DeezerListResponse<DeezerEntity>>(topTracksBody)

        if (topTracksError || topTracksResponse?.error) {
          return this.createException(
            topTracksError ??
              topTracksResponse?.error?.message ??
              'Failed to fetch Deezer artist top tracks.',
            'common'
          )
        }

        const tracks = (topTracksResponse?.data ?? [])
          .map((item) => this.buildTrack(item, entity.picture_xl ?? null))
          .filter((track): track is DeezerTrackData => track !== null)

        if (tracks.length === 0) return { loadType: 'empty', data: {} }

        return {
          loadType: 'artist',
          data: {
            info: {
              name: `${entity.name ?? 'Unknown Artist'}'s Top Tracks`,
              selectedTrack: 0
            },
            pluginInfo: {} as Record<string, unknown>,
            tracks
          } satisfies DeezerPlaylistData
        }
      }
    }
  }

  public async getTrackUrl(
    decodedTrack: TrackInfo,
    _itag?: number,
    forceRefresh = false
  ): Promise<TrackUrlResult | SourceResult> {
    const cacheManager = this.nodelink.trackCacheManager
    if (!forceRefresh) {
      const cached = cacheManager?.get<DeezerTrackUrlSuccess>(
        'deezer',
        decodedTrack.identifier
      )
      if (cached) return cached
    }

    if (this.cookie && this.csrfToken && this.licenseToken) {
      try {
        const { body: trackBody, error: trackError } = await makeRequest(
          `https://www.deezer.com/ajax/gw-light.php?method=song.getListData&input=3&api_version=1.0&api_token=${this.csrfToken}`,
          {
            method: 'POST',
            headers: { Cookie: this.cookie },
            body: { sng_ids: [decodedTrack.identifier] },
            disableBodyCompression: true
          }
        )
        const trackResponse =
          this.getJsonBody<DeezerGatewayListResponse<DeezerGatewayTrackData>>(
            trackBody
          )
        const gatewayError = this.getGatewayErrorMessage(trackResponse?.error)

        if (trackError || gatewayError) {
          throw new Error(
            trackError ?? gatewayError ?? 'Deezer gateway failed.'
          )
        }

        const trackInfo = trackResponse?.results?.data?.[0]
        if (!trackInfo?.TRACK_TOKEN) {
          throw new Error('Deezer track token was not found.')
        }

        const { body: streamBody, error: streamError } = await makeRequest(
          'https://media.deezer.com/v1/get_url',
          {
            method: 'POST',
            body: {
              license_token: this.licenseToken,
              media: [
                {
                  type: 'FULL',
                  formats: [
                    { cipher: 'BF_CBC_STRIPE', format: 'FLAC' },
                    { cipher: 'BF_CBC_STRIPE', format: 'MP3_256' },
                    { cipher: 'BF_CBC_STRIPE', format: 'MP3_128' },
                    { cipher: 'BF_CBC_STRIPE', format: 'MP3_MISC' }
                  ]
                }
              ],
              track_tokens: [trackInfo.TRACK_TOKEN]
            },
            disableBodyCompression: true
          }
        )
        const streamResponse = this.getJsonBody<DeezerMediaResponse>(streamBody)

        if (streamError) throw new Error(streamError)

        const media = streamResponse?.data?.[0]?.media?.[0]
        const streamUrl = media?.sources?.[0]?.url
        if (media?.format && streamUrl) {
          const result: DeezerTrackUrlSuccess = {
            url: streamUrl,
            protocol: 'https',
            format: media.format.startsWith('MP3') ? 'mp3' : 'flac',
            additionalData: { ...trackInfo }
          }

          cacheManager?.set(
            'deezer',
            decodedTrack.identifier,
            result,
            TRACK_CACHE_TTL_MS
          )
          return result
        }
      } catch (error) {
        const errMsg = this.getErrorMessage(error)
        if (errMsg.toLowerCase().includes('csrf') && !forceRefresh) {
          logger(
            'warn',
            'Deezer',
            `CSRF token expired (${errMsg}). Evicting cache and refreshing credentials...`
          )
          const cm = this.nodelink.credentialManager
          cm?.delete?.('deezer_csrf_token')
          cm?.delete?.('deezer_license_token')
          cm?.delete?.('deezer_cookie')
          this.csrfToken = null
          this.licenseToken = null
          this.cookie = null
          const success = await this.performSetup()
          if (success && this.cookie && this.csrfToken && this.licenseToken) {
            logger(
              'info',
              'Deezer',
              'Credentials refreshed. Retrying direct stream...'
            )
            return this.getTrackUrl(decodedTrack, _itag, true)
          }
          logger(
            'warn',
            'Deezer',
            'Failed to refresh credentials. Falling back to search.'
          )
        } else {
          logger(
            'warn',
            'Deezer',
            `Direct stream failed for ${decodedTrack.title}: ${errMsg}. Falling back to default search.`
          )
        }
      }
    }

    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return this.createException(
        'No source manager is available for fallback resolution.',
        'fault',
        'StreamLink'
      )
    }

    const query = `${decodedTrack.title} ${decodedTrack.author}`
    let searchResult = await sourceManager.searchWithDefault(
      decodedTrack.isrc ? `"${decodedTrack.isrc}"` : query
    )

    if (this.extractTrackData(searchResult).length === 0) {
      searchResult = await sourceManager.searchWithDefault(query)
    }

    const candidates = this.extractTrackData(searchResult)
    const bestMatch = getBestMatch(
      candidates,
      decodedTrack
    ) as DeezerTrackData | null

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

  public async executeVariant(
    variant: SourceTestVariant,
    track: TrackInfo,
    streamSpec?: SourceTestStreamSpec
  ): Promise<SourceTestVariantResult> {
    const urlData = await this.getTrackUrl(track)
    if (
      !urlData ||
      'exception' in urlData ||
      !('url' in urlData) ||
      !urlData.url
    ) {
      const errorMsg =
        urlData && 'exception' in urlData && urlData.exception?.message
          ? urlData.exception.message
          : 'Failed to resolve track streaming URL'
      return {
        variant: variant.id,
        resolved: false,
        error: errorMsg
      }
    }

    const container = 'MP3'
    const codec = 'MP3'

    if (!streamSpec?.required) {
      return {
        variant: variant.id,
        resolved: true,
        track:
          'newTrack' in urlData && urlData.newTrack
            ? urlData.newTrack.info
            : track,
        container,
        codec
      }
    }

    const streamResult = await this.loadStream(
      track,
      urlData.url,
      'protocol' in urlData ? urlData.protocol : undefined,
      'additionalData' in urlData ? urlData.additionalData : undefined
    )

    if (!('stream' in streamResult) || !streamResult.stream) {
      const errorMsg =
        'exception' in streamResult && streamResult.exception?.message
          ? streamResult.exception.message
          : 'Failed to load stream'
      return {
        variant: variant.id,
        resolved: false,
        error: errorMsg
      }
    }

    return {
      variant: variant.id,
      resolved: true,
      track:
        'newTrack' in urlData && urlData.newTrack
          ? urlData.newTrack.info
          : track,
      stream: streamResult.stream,
      httpStatus: 200,
      container,
      codec
    }
  }

  public async loadStream(
    decodedTrack: TrackInfo,
    url: string,
    _format?: string,
    additionalData?: TrackUrlResult['additionalData']
  ): Promise<TrackStreamResult | SourceResult> {
    const playerSignal =
      additionalData?.signal instanceof AbortSignal
        ? additionalData.signal
        : undefined
    const controller = new AbortController()
    const signal = playerSignal
      ? AbortSignal.any([controller.signal, playerSignal])
      : controller.signal
    try {
      signal.throwIfAborted()
      const streamData = this.getAdditionalData(additionalData)
      if (!streamData.SNG_ID) {
        return this.createException(
          'Deezer stream metadata is missing the song identifier.',
          'fault'
        )
      }

      const outputStream = new PassThrough({ highWaterMark: 64 * 1024 })
      const trackKey = this.calculateKey(streamData.SNG_ID)
      const headers: HttpRequestHeaders & { Range?: string } = {
        'accept-encoding': 'identity'
      }
      const bufferSize = 2048
      let chunkIndex = 0
      let rangeStart = 0
      let bytesReceived = 0
      let totalBytesReceived = 0
      let remainder = Buffer.alloc(0)
      let discardLeadBytes = 0
      let targetByte = 0

      if (
        typeof streamData.startTime === 'number' &&
        streamData.startTime > 0 &&
        streamData.FILESIZE !== undefined &&
        streamData.DURATION !== undefined
      ) {
        const durationSeconds = this.toNumber(streamData.DURATION)
        const fileSize = this.toNumber(streamData.FILESIZE)

        if (
          durationSeconds &&
          fileSize &&
          durationSeconds > 0 &&
          fileSize > 0
        ) {
          const byteRate = fileSize / (durationSeconds * 1000)
          targetByte = Math.floor(streamData.startTime * byteRate)
          const initialChunkIndex = Math.floor(targetByte / bufferSize)
          const byteOffset = initialChunkIndex * bufferSize
          discardLeadBytes = targetByte - byteOffset

          if (byteOffset > 0) {
            headers.Range = `bytes=${byteOffset}-`
            rangeStart = byteOffset
          }
          chunkIndex = initialChunkIndex
        }
      }

      const response = await makeRequest(url, {
        method: 'GET',
        streamOnly: true,
        signal,
        headers
      })

      if (
        signal.aborted ||
        response.error ||
        (response.statusCode !== 200 && response.statusCode !== 206) ||
        !response.stream
      ) {
        ;(response.stream as Readable | undefined)?.destroy()
        signal.throwIfAborted()
        const message =
          response.error ??
          `Request failed with status ${response.statusCode ?? 'unknown'}`
        return this.createException(message, 'fault', 'Upstream')
      }

      let sourceExpectedBytes: number | null = null
      let totalFileSize: number | null = null
      if (response.statusCode === 200) {
        chunkIndex = 0
        rangeStart = 0
        discardLeadBytes = targetByte
        sourceExpectedBytes = this.getContentLength(response.headers)
        totalFileSize = sourceExpectedBytes
      } else {
        const parsedRange = this.parseContentRange(response.headers)
        if (!parsedRange || parsedRange.start !== rangeStart) {
          ;(response.stream as Readable).destroy()
          return this.createException(
            `Initial Deezer Range response did not start at byte ${rangeStart}.`,
            'fault',
            'Upstream'
          )
        }
        const cl = this.getContentLength(response.headers)
        if (cl !== null && cl !== parsedRange.length) {
          ;(response.stream as Readable).destroy()
          return this.createException(
            `Deezer Content-Range length (${parsedRange.length}) does not match Content-Length (${cl}).`,
            'fault',
            'Upstream'
          )
        }
        sourceExpectedBytes = parsedRange.length
        if (parsedRange.total !== null) {
          totalFileSize = parsedRange.total
        }
      }

      let sourceStream: Readable | undefined = response.stream as Readable
      const blowfish = new BlowfishCBC(trackKey)
      let cancelled = false
      let retriesWithoutStableProgress = 0
      let bytesAtLastStableProgress = 0
      const retryStableProgressBytes = 64 * 1024
      const retryStableDurationMs = 5000
      const retryDelays = [250, 500, 1000]

      const outputBatchSize = 16 * 1024
      const cooperativeYieldBytes = 32 * 1024

      const cancel = (): void => {
        cancelled = true
        signal.removeEventListener('abort', onAbort)
        outputStream.off('close', cancel)
        outputStream.off('error', cancel)
        controller.abort()
        sourceStream?.destroy()
        sourceStream = undefined
      }
      const onAbort = () => {
        cancel()
        outputStream.destroy()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      outputStream.once('close', cancel)
      outputStream.once('error', cancel)

      const waitForDrain = (): Promise<void> =>
        new Promise((resolve) => {
          if (
            cancelled ||
            outputStream.destroyed ||
            outputStream.writableEnded
          ) {
            resolve()
            return
          }
          let settled = false
          const done = (): void => {
            if (settled) return
            settled = true
            outputStream.removeListener('drain', done)
            outputStream.removeListener('close', done)
            outputStream.removeListener('error', done)
            resolve()
          }
          outputStream.once('drain', done)
          outputStream.once('close', done)
          outputStream.once('error', done)
          if (
            cancelled ||
            outputStream.destroyed ||
            outputStream.writableEnded
          ) {
            done()
          }
        })

      const write = (data: Buffer): Promise<void> | undefined => {
        if (cancelled || outputStream.destroyed || outputStream.writableEnded)
          return
        if (!outputStream.write(data)) return waitForDrain()
      }

      const consume = async (): Promise<void> => {
        while (!cancelled) {
          const responseStartTime = performance.now()
          let responseBytes = 0
          try {
            if (!sourceStream) {
              const offset = rangeStart + bytesReceived
              const resumed = await makeRequest(url, {
                method: 'GET',
                streamOnly: true,
                signal,
                headers: {
                  Range: `bytes=${offset}-`,
                  'accept-encoding': 'identity'
                },
                maxRetries: 0
              })
              if (cancelled) {
                ;(resumed.stream as Readable | undefined)?.destroy()
                return
              }

              if (resumed.statusCode === 416) {
                const total = this.parseUnsatisfiedRangeTotal(resumed.headers)
                ;(resumed.stream as Readable | undefined)?.destroy()
                if (total !== null && offset === total) {
                  break
                }
                throw new Error(
                  `Deezer Range 416 out-of-bounds at byte ${offset} (total: ${total ?? 'unknown'})`
                )
              }

              const parsedRange = this.parseContentRange(resumed.headers)
              if (
                resumed.error ||
                resumed.statusCode !== 206 ||
                !resumed.stream ||
                !parsedRange ||
                parsedRange.start !== offset
              ) {
                ;(resumed.stream as Readable | undefined)?.destroy()
                throw new Error(
                  resumed.error ??
                    `Invalid Deezer Range response at byte ${offset} (HTTP ${resumed.statusCode ?? 'unknown'})`
                )
              }

              const cl = this.getContentLength(resumed.headers)
              if (cl !== null && cl !== parsedRange.length) {
                ;(resumed.stream as Readable).destroy()
                throw new Error(
                  `Deezer resumed Content-Range length (${parsedRange.length}) does not match Content-Length (${cl})`
                )
              }

              sourceStream = resumed.stream as Readable
              sourceExpectedBytes = parsedRange.length
              if (parsedRange.total !== null) {
                totalFileSize = parsedRange.total
              }
              rangeStart = offset
              bytesReceived = 0
            }

            const current = sourceStream
            let bytesSinceYield = 0

            for await (const value of current) {
              if (cancelled || outputStream.destroyed) return
              const chunk = value as Buffer
              responseBytes += chunk.length
              bytesReceived += chunk.length
              totalBytesReceived += chunk.length

              let data = chunk
              if (remainder.length > 0) {
                data = Buffer.concat([remainder, chunk])
                remainder = Buffer.alloc(0)
              }

              const completeLength = data.length - (data.length % bufferSize)
              let processed = 0

              while (processed < completeLength) {
                const batchLength = Math.min(
                  outputBatchSize,
                  completeLength - processed
                )
                const batch = Buffer.allocUnsafe(batchLength)
                let batchOffset = 0

                while (batchOffset < batchLength) {
                  const encryptedBlock = data.subarray(
                    processed,
                    processed + bufferSize
                  )
                  if (encryptedBlock.length !== bufferSize) {
                    throw new Error(
                      `Invalid Deezer encrypted block length: ${encryptedBlock.length}/${bufferSize}`
                    )
                  }
                  if (chunkIndex % 3 === 0) {
                    blowfish.setIv(IV)
                    const decrypted = blowfish.decode(encryptedBlock)
                    if (decrypted.length !== bufferSize) {
                      throw new Error(
                        `Invalid Blowfish output length: ${decrypted.length}/${bufferSize}`
                      )
                    }
                    decrypted.copy(batch, batchOffset)
                  } else {
                    encryptedBlock.copy(batch, batchOffset)
                  }
                  chunkIndex++
                  processed += bufferSize
                  batchOffset += bufferSize
                }

                let toWrite: Buffer | null = batch
                if (discardLeadBytes > 0) {
                  if (toWrite.length <= discardLeadBytes) {
                    discardLeadBytes -= toWrite.length
                    toWrite = null
                  } else {
                    toWrite = toWrite.subarray(discardLeadBytes)
                    discardLeadBytes = 0
                  }
                }

                if (toWrite && toWrite.length > 0) {
                  const pendingDrain = write(toWrite)
                  if (pendingDrain) await pendingDrain
                  if (cancelled || outputStream.destroyed) return
                }

                bytesSinceYield += batch.length
                if (bytesSinceYield >= cooperativeYieldBytes) {
                  bytesSinceYield = 0
                  await new Promise<void>((resolve) => setImmediate(resolve))
                  if (cancelled || outputStream.destroyed) return
                }
              }

              if (processed < data.length) {
                remainder = Buffer.from(data.subarray(processed))
              }
            }

            if (
              sourceExpectedBytes !== null &&
              responseBytes !== sourceExpectedBytes
            ) {
              throw new Error(
                `Deezer range size mismatch (${responseBytes}/${sourceExpectedBytes} bytes)`
              )
            }

            sourceStream = undefined
            current.destroy()

            const currentTotalPosition = rangeStart + responseBytes
            if (
              totalFileSize !== null &&
              currentTotalPosition < totalFileSize
            ) {
              rangeStart = currentTotalPosition
              bytesReceived = 0
              continue
            }

            break
          } catch (error) {
            sourceStream?.destroy()
            sourceStream = undefined
            if (cancelled || outputStream.destroyed) return
            const streamError =
              error instanceof Error ? error : new Error(String(error))

            const responseDurationMs = performance.now() - responseStartTime
            const cumulativeProgressBytes =
              totalBytesReceived - bytesAtLastStableProgress

            if (
              cumulativeProgressBytes >= retryStableProgressBytes ||
              (responseBytes > 0 && responseDurationMs >= retryStableDurationMs)
            ) {
              retriesWithoutStableProgress = 0
              bytesAtLastStableProgress = totalBytesReceived
            }

            if (retriesWithoutStableProgress < retryDelays.length) {
              const baseDelay =
                retryDelays[retriesWithoutStableProgress++] ?? 250
              const retryDelay = Math.round(
                baseDelay * (0.75 + Math.random() * 0.5)
              )
              logger(
                'debug',
                'Sources',
                `Deezer stream connection interrupted for track ${decodedTrack.title} at byte ${rangeStart + bytesReceived}: ${streamError.message}. Retrying at aligned boundary in ${retryDelay}ms (attempt ${retriesWithoutStableProgress}/${retryDelays.length})...`
              )
              await delay(retryDelay, undefined, { signal }).catch(() => {})
              continue
            }
            logger(
              'error',
              'Sources',
              `Error in Deezer source stream for track ${decodedTrack.title}: ${streamError.message}`
            )
            outputStream.destroy(streamError)
            return
          }
        }

        if (cancelled || outputStream.destroyed) return
        if (remainder.length > 0) {
          let toWrite: Buffer | null = remainder
          if (discardLeadBytes > 0) {
            if (toWrite.length <= discardLeadBytes) {
              discardLeadBytes -= toWrite.length
              toWrite = null
            } else {
              toWrite = toWrite.subarray(discardLeadBytes)
              discardLeadBytes = 0
            }
          }
          if (toWrite && toWrite.length > 0) {
            const pendingDrain = write(toWrite)
            if (pendingDrain) await pendingDrain
          }
        }
        remainder = Buffer.alloc(0)
        if (!outputStream.destroyed && !outputStream.writableEnded) {
          outputStream.emit('finishBuffering')
          outputStream.end()
        }
      }

      void consume()

      return { stream: outputStream }
    } catch (error) {
      if (signal.aborted)
        return this.createException('Deezer playback cancelled', 'common')
      logger(
        'error',
        'Sources',
        `Failed to load Deezer stream for ${decodedTrack.identifier}: ${this.getErrorMessage(error)}`
      )
      return this.createException(this.getErrorMessage(error), 'fault')
    }
  }

  private async performSetup(): Promise<boolean> {
    logger('info', 'Sources', 'Initializing Deezer source...')

    const credentialManager = this.nodelink.credentialManager
    const cachedCsrf = credentialManager?.get<string>('deezer_csrf_token')
    const cachedLicense = credentialManager?.get<string>('deezer_license_token')
    const cachedCookie = credentialManager?.get<string>('deezer_cookie')

    if (cachedCsrf && cachedLicense && cachedCookie) {
      this.csrfToken = cachedCsrf
      this.licenseToken = cachedLicense
      this.cookie = cachedCookie
      logger(
        'info',
        'Sources',
        'Loaded Deezer credentials from CredentialManager.'
      )
      return true
    }

    try {
      const arl = this.config.sources?.deezer?.arl
      const initialCookie =
        typeof arl === 'string' && arl.length > 0 ? `arl=${arl}` : ''

      const response = await makeRequest(
        'https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData&input=3&api_version=1.0&api_token=',
        {
          method: 'GET',
          headers: initialCookie ? { Cookie: initialCookie } : undefined
        }
      )
      const userData = this.getJsonBody<DeezerUserDataResponse>(response.body)

      if (response.error || !userData?.results) {
        throw new Error(response.error ?? 'Failed to fetch Deezer user data.')
      }

      const responseCookies = this.getCookieHeaderValue(response.headers)
      this.cookie = initialCookie
        ? responseCookies
          ? `${initialCookie}; ${responseCookies}`
          : initialCookie
        : responseCookies
      this.csrfToken = userData.results.checkForm ?? null
      this.licenseToken = userData.results.USER?.OPTIONS?.license_token ?? null

      if (!this.cookie || !this.csrfToken || !this.licenseToken) {
        throw new Error('CSRF token, license token, or cookie was missing.')
      }

      credentialManager?.set(
        'deezer_csrf_token',
        this.csrfToken,
        CREDENTIAL_TTL_MS
      )
      credentialManager?.set(
        'deezer_license_token',
        this.licenseToken,
        CREDENTIAL_TTL_MS
      )
      credentialManager?.set('deezer_cookie', this.cookie, CREDENTIAL_TTL_MS)

      logger('info', 'Sources', 'Deezer source setup successfully.')
      return true
    } catch (error) {
      logger(
        'error',
        'Sources',
        `Failed to setup Deezer source: ${this.getErrorMessage(error)}`
      )
      return false
    }
  }

  private buildMetadataTrack(
    item: DeezerEntity,
    type: Exclude<DeezerSearchType, 'track'>
  ): DeezerTrackData | null {
    if (item.id === undefined || item.id === null || item.id === '') return null

    const identifier = String(item.id)
    const artworkUrl =
      item.cover_xl ??
      item.cover_big ??
      item.cover_medium ??
      item.picture_xl ??
      item.picture_big ??
      item.picture_medium ??
      null

    const info: DeezerTrackInfo = {
      title:
        type === 'artist'
          ? item.name?.trim() || 'Unknown Artist'
          : item.title?.trim() || 'Unknown Title',
      author:
        type === 'album'
          ? item.artist?.name?.trim() || 'Unknown Artist'
          : type === 'playlist'
            ? item.user?.name?.trim() || item.creator?.name?.trim() || 'Deezer'
            : 'Deezer',
      length: 0,
      identifier,
      isStream: false,
      uri:
        item.link ||
        `https://www.deezer.com/${type}/${encodeURIComponent(identifier)}`,
      artworkUrl,
      isrc: null,
      sourceName: 'deezer',
      position: 0,
      details: [],
      isSeekable: type !== 'artist'
    }

    const pluginInfo: DeezerTrackPluginInfo = { type }
    if (typeof item.nb_tracks === 'number') {
      pluginInfo.trackCount = item.nb_tracks
    }

    return { encoded: encodeTrack(info), info, pluginInfo }
  }

  private buildTrack(
    item: DeezerEntity,
    artworkUrl: string | null = null
  ): DeezerTrackData | null {
    if (item.id === undefined || item.id === null || item.id === '') return null

    const trackInfo: DeezerTrackInfo = {
      identifier: String(item.id),
      isSeekable: true,
      author: item.artist?.name?.trim() || 'Unknown Artist',
      length: this.toMilliseconds(item.duration),
      isStream: false,
      position: 0,
      title: item.title?.trim() || 'Unknown Title',
      uri:
        item.link ||
        `https://www.deezer.com/track/${encodeURIComponent(String(item.id))}`,
      artworkUrl:
        artworkUrl ??
        item.album?.cover_xl ??
        item.album?.cover_big ??
        item.album?.cover_medium ??
        null,
      isrc: item.isrc ?? null,
      sourceName: 'deezer',
      details: []
    }

    const pluginInfo: DeezerTrackPluginInfo = {}
    if (item.album?.title?.trim())
      pluginInfo.albumName = item.album.title.trim()
    if (
      item.album?.id !== undefined &&
      item.album.id !== null &&
      item.album.id !== ''
    ) {
      pluginInfo.albumUrl = `https://www.deezer.com/album/${item.album.id}`
    }
    if (
      item.artist?.id !== undefined &&
      item.artist.id !== null &&
      item.artist.id !== ''
    ) {
      pluginInfo.artistUrl = `https://www.deezer.com/artist/${item.artist.id}`
    }
    if (item.artist?.picture_xl)
      pluginInfo.artistArtworkUrl = item.artist.picture_xl
    if (item.preview) pluginInfo.previewUrl = item.preview

    return { encoded: encodeTrack(trackInfo), info: trackInfo, pluginInfo }
  }

  private buildRecommendationTrack(
    item: DeezerRecommendationItem
  ): DeezerTrackData | null {
    if (item.SNG_ID === undefined || item.SNG_ID === null) return null

    const info: DeezerTrackInfo = {
      identifier: String(item.SNG_ID),
      isSeekable: true,
      author: item.ART_NAME?.trim() || 'Unknown Artist',
      length: this.toMilliseconds(item.DURATION),
      isStream: false,
      position: 0,
      title: item.SNG_TITLE?.trim() || 'Unknown Title',
      uri: `https://www.deezer.com/track/${item.SNG_ID}`,
      artworkUrl: item.ALB_PICTURE
        ? `https://e-cdns-images.dzcdn.net/images/cover/${item.ALB_PICTURE}/1000x1000-000000-80-0-0.jpg`
        : null,
      isrc: item.ISRC ?? null,
      sourceName: 'deezer',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  private extractIsrc(input: string): string | null {
    const match = input.trim().match(ISRC_REGEX)
    return match?.[1] ? match[1].replace(/-/g, '').toUpperCase() : null
  }

  private async fetchTrackByIsrc(isrc: string): Promise<DeezerEntity | null> {
    const { body, error } = await makeRequest(
      `https://api.deezer.com/2.0/track/isrc:${isrc}`,
      { method: 'GET' }
    )
    const track = this.getJsonBody<DeezerEntity>(body)

    if (error || track?.error) {
      if (track?.error?.code === 800) return null
      throw new Error(
        error ?? track?.error?.message ?? 'Failed to fetch track by ISRC.'
      )
    }

    return track
  }

  private isSearchType(value: string): value is DeezerSearchType {
    return (
      value === 'track' ||
      value === 'album' ||
      value === 'playlist' ||
      value === 'artist'
    )
  }

  private getJsonBody<T>(body: HttpRequestResult['body']): T | null {
    if (
      body === null ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Buffer.isBuffer(body)
    ) {
      return null
    }

    return body as T
  }

  private getTextBody(body: HttpRequestResult['body']): string | null {
    if (typeof body === 'string') return body
    if (Buffer.isBuffer(body)) return body.toString('utf8')
    return null
  }

  private getCookieHeaderValue(
    headers: HttpResponseHeaders | undefined
  ): string {
    const setCookie = headers?.['set-cookie']
    if (Array.isArray(setCookie)) return setCookie.join('; ')
    return typeof setCookie === 'string' ? setCookie : ''
  }

  private getGatewayErrorMessage(
    errorPayload: DeezerGatewayListResponse<unknown>['error']
  ): string | null {
    if (!errorPayload) return null
    if (typeof errorPayload === 'string') return errorPayload || null
    if (Array.isArray(errorPayload)) {
      const messages = errorPayload.filter(
        (value): value is string =>
          typeof value === 'string' && value.length > 0
      )
      return messages.length > 0 ? messages.join('; ') : null
    }

    const values = Object.values(errorPayload).filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    )
    return values.length > 0 ? values.join('; ') : null
  }

  private getAdditionalData(
    value: TrackUrlResult['additionalData']
  ): DeezerGatewayTrackData {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}

    const data = value as DeezerGatewayTrackData
    return {
      SNG_ID:
        typeof data.SNG_ID === 'string' || typeof data.SNG_ID === 'number'
          ? data.SNG_ID
          : undefined,
      TRACK_TOKEN:
        typeof data.TRACK_TOKEN === 'string' ? data.TRACK_TOKEN : undefined,
      FILESIZE:
        typeof data.FILESIZE === 'string' || typeof data.FILESIZE === 'number'
          ? data.FILESIZE
          : undefined,
      DURATION:
        typeof data.DURATION === 'string' || typeof data.DURATION === 'number'
          ? data.DURATION
          : undefined,
      startTime: typeof data.startTime === 'number' ? data.startTime : undefined
    }
  }

  private extractTrackData(result: SourceResult): DeezerTrackData[] {
    if (result.loadType !== 'search' || !Array.isArray(result.data)) return []
    return result.data.filter((item): item is DeezerTrackData =>
      this.isTrackData(item)
    )
  }

  private isTrackData(value: unknown): value is DeezerTrackData {
    if (!value || typeof value !== 'object') return false

    const record = value as {
      encoded?: unknown
      info?: Partial<TrackInfo>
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

  private getSourceManager(): DeezerSourceManager | null {
    const sourceManager = this.nodelink.sources as
      | DeezerSourceManager
      | undefined
    return sourceManager ?? null
  }

  private createException(
    message: string,
    severity: string,
    cause?: string
  ): SourceResult {
    return { loadType: 'error', exception: { message, severity, cause } }
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  private toMilliseconds(value: number | string | undefined): number {
    const numericValue = this.toNumber(value)
    return numericValue ? numericValue * 1000 : 0
  }

  private toNumber(value: number | string | undefined): number | null {
    if (value === undefined || value === null || value === '') return null
    const numericValue = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(numericValue) ? numericValue : null
  }

  private getContentLength(headers?: HttpResponseHeaders): number | null {
    const values = headers as Record<string, unknown> | undefined
    const raw = values?.['content-length'] ?? values?.['Content-Length']
    const value = Array.isArray(raw) ? raw[0] : raw
    const length = Number(value)
    return Number.isSafeInteger(length) && length >= 0 ? length : null
  }

  private getMaxSearchResults(): number {
    const limit = this.config.search?.maxResults
    return typeof limit === 'number' && limit > 0 ? limit : 10
  }

  private getMaxCollectionLength(fallback: number): number {
    const limit = this.config.playback?.maxPlaylistLength
    return typeof limit === 'number' && limit > 0 ? limit : fallback
  }

  private calculateKey(songId: number | string): Buffer {
    const key = this.config.sources?.deezer?.decryptionKey
    if (typeof key !== 'string' || key.length !== 16) {
      throw new Error(
        'A valid 16-character Deezer decryptionKey is not provided in the configuration.'
      )
    }

    const songIdHash = crypto
      .createHash('md5')
      .update(String(songId), 'ascii')
      .digest('hex')
    const trackKey = Buffer.alloc(16)

    for (let index = 0; index < 16; index++) {
      trackKey[index] =
        songIdHash.charCodeAt(index) ^
        songIdHash.charCodeAt(index + 16) ^
        key.charCodeAt(index)
    }

    return trackKey
  }

  private parseContentRange(
    headers?: HttpResponseHeaders | Record<string, unknown>
  ): DeezerParsedContentRange | null {
    if (!headers) return null
    const raw = headers['content-range'] ?? headers['Content-Range']
    const header = Array.isArray(raw) ? raw[0] : raw
    if (typeof header !== 'string') return null
    const match = header.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i)
    if (!match) return null
    const start = Number(match[1])
    const end = Number(match[2])
    const total = match[3] === '*' ? null : Number(match[3])
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end < start
    )
      return null
    if (total !== null && (!Number.isSafeInteger(total) || end >= total))
      return null
    return {
      start,
      end,
      total,
      length: end - start + 1
    }
  }

  private parseUnsatisfiedRangeTotal(
    headers?: HttpResponseHeaders | Record<string, unknown>
  ): number | null {
    if (!headers) return null
    const raw = headers['content-range'] ?? headers['Content-Range']
    const header = Array.isArray(raw) ? raw[0] : raw
    if (typeof header !== 'string') return null
    const match = header.match(/^bytes\s+\*\/(\d+)$/i)
    if (!match) return null
    const total = Number(match[1])
    return Number.isSafeInteger(total) ? total : null
  }
}
