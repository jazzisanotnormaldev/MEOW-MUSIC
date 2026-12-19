import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  HttpRequestHeaders,
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

const IHEART_API_V2 = 'https://us.api.iheart.com/api/v2'
const IHEART_API_V1 = 'https://api2.iheart.com/api/v1'
const IHEART_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const IHEART_HEADERS: HttpRequestHeaders = {
  'User-Agent': IHEART_USER_AGENT,
  Accept: 'application/json',
  Origin: 'https://www.iheart.com',
  Referer: 'https://www.iheart.com/'
}
const IHEART_PATTERN =
  /https?:\/\/(?:www\.)?iheart\.com\/live\/(?:[a-zA-Z0-9-]+-)?(\d+)\/?$/

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface IheartRuntimeOptions {
  maxSearchResults?: number
  search?: {
    maxResults?: number
  }
}

interface IheartNamedEntry {
  name: string | null
}

interface IheartMarket {
  cityName: string | null
}

interface IheartStation {
  id: string | null

  stationId: string | null

  name: string | null

  callLetters: string | null

  stationName: string | null

  logo: string | null

  newThumbnailUrl: string | null

  profileImage: string | null

  imageUrl: string | null

  markets: IheartMarket[]

  city: string | null

  description: string | null

  genres: IheartNamedEntry[]

  genre: IheartNamedEntry | null

  genreName: string | null

  freq: string | null

  frequency: string | null

  band: string | null

  stateAbbreviation: string | null

  website: string | null

  streams: Record<string, string>
}

interface IheartTrackPluginInfo {
  [x: string]: unknown
  description: string | null

  genre: string | null

  frequency: string | null

  band: string | null

  city: string | null

  state: string | null

  website: string | null
}

interface IheartTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: false

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface IheartTrackData {
  encoded: string

  info: IheartTrackInfo

  pluginInfo: IheartTrackPluginInfo
}

interface IheartSourceManager {
  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>

  getSource: (name: string) => {
    loadStream?: (
      track: TrackInfo,
      url: string
    ) => Promise<TrackStreamResult | SourceResult>
  } | null
}

export default class IheartradioSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'iheartradio.station.resolve',
      name: 'iHeartRadio Station URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.iheart.com/live/1469/'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Z100' },
          isStream: { op: 'equals', value: true },
          sourceName: { op: 'equals', value: 'iheartradio' }
        }
      }
    },
    {
      id: 'iheartradio.station.slug',
      name: 'iHeartRadio Station URL with slug resolution',
      input: {
        type: 'resolve',
        value: 'https://www.iheart.com/live/z100-1469/'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Z100' },
          isStream: { op: 'equals', value: true },
          sourceName: { op: 'equals', value: 'iheartradio' }
        }
      }
    },
    {
      id: 'iheartradio.search.ihsearch',
      name: 'iHeartRadio Search query (ihsearch:)',
      input: {
        type: 'search',
        value: 'Z100',
        searchType: 'ihsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Z100' },
          sourceName: { op: 'equals', value: 'iheartradio' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly patterns: RegExp[] = [IHEART_PATTERN]

  public readonly searchTerms = ['ihsearch', 'iheartradio']

  public readonly recommendationTerm: string[] = []

  public readonly priority = 60

  public readonly maxSearchResults: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink

    const options = nodelink.options as IheartRuntimeOptions
    this.maxSearchResults =
      typeof options.search?.maxResults === 'number' &&
      Number.isInteger(options.search?.maxResults) &&
      options.search?.maxResults > 0
        ? options.search.maxResults
        : 10
    this.streamCapabilities = {
      protocols: ['http', 'https'],
      formats: ['aac', 'mp3'],
      codecs: ['aac', 'mpeg']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded iHeartRadio source.')
    return true
  }

  public async requestJson(url: string): Promise<JsonRecord | null> {
    try {
      const { body, error, statusCode } = await http1makeRequest(url, {
        headers: IHEART_HEADERS
      })

      if (error || statusCode !== 200) {
        logger('warn', 'iHeart', `HTTP ${error ?? statusCode} for ${url}`)
        return null
      }

      return this.parseJsonBody(body)
    } catch (error) {
      logger(
        'error',
        'iHeart',
        `Request failed for ${url}: ${error instanceof Error ? error.message : 'unknown error'}`
      )
      return null
    }
  }

  public async resolvePls(plsUrl: string): Promise<string> {
    try {
      const { body, error, statusCode } = await http1makeRequest(plsUrl, {
        headers: { 'User-Agent': IHEART_USER_AGENT }
      })

      if (error || statusCode !== 200) {
        return plsUrl
      }

      const text = this.getTextBody({ body })
      if (!text) return plsUrl

      const match = text.match(/^File\d+=(.+)$/m)
      return match?.[1]?.trim() || plsUrl
    } catch {
      return plsUrl
    }
  }

  public async getStreamUrl(stationId: string): Promise<string | null> {
    try {
      const data = await this.requestJson(
        `${IHEART_API_V2}/content/liveStations/${stationId}`
      )

      if (!data) return null

      const station = this.extractStation(data)
      if (!station) return null

      const streamUrl = this.selectStreamUrl(station.streams)

      if (!streamUrl) {
        logger('warn', 'iHeart', `No stream URL found for station ${stationId}`)
        return null
      }

      if (streamUrl.endsWith('.pls')) {
        return this.resolvePls(streamUrl)
      }

      return streamUrl
    } catch (error) {
      logger(
        'error',
        'iHeart',
        `_getStreamUrl failed for ${stationId}: ${error instanceof Error ? error.message : 'unknown error'}`
      )
      return null
    }
  }

  public buildTrack(station: IheartStation): IheartTrackData | null {
    const id = station.id || station.stationId
    if (!id) return null

    const city = station.markets[0]?.cityName || station.city || null
    const name =
      station.name ||
      station.callLetters ||
      station.stationName ||
      `iHeart Station ${id}`
    const artworkUrl =
      station.logo ||
      station.newThumbnailUrl ||
      station.profileImage ||
      station.imageUrl ||
      null

    const info: IheartTrackInfo = {
      identifier: id,
      isSeekable: false,
      author: city || 'iHeartRadio',
      length: 0,
      isStream: true,
      position: 0,
      title: name,
      uri: `https://www.iheart.com/live/${id}/`,
      artworkUrl,
      isrc: null,
      sourceName: 'iheartradio',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo: {
        description: station.description,
        genre:
          station.genres[0]?.name || station.genre?.name || station.genreName,
        frequency: station.freq || station.frequency || null,
        band: station.band,
        city,
        state: station.stateAbbreviation,
        website: station.website
      }
    }
  }

  public async search(query: string): Promise<SourceResult> {
    try {
      const encoded = encodeURIComponent(query)
      const data = await this.requestJson(
        `${IHEART_API_V1}/catalog/searchAll` +
          `?keywords=${encoded}` +
          '&bestMatch=True' +
          '&queryStation=True' +
          '&queryArtist=False' +
          '&queryTrack=False' +
          '&queryTalkShow=True' +
          '&startIndex=0' +
          `&maxRows=${this.maxSearchResults}` +
          '&queryFeaturedStation=True' +
          '&queryBundle=False' +
          '&queryTalkTheme=False' +
          '&amp_version=4.11.0'
      )

      if (!data) return { loadType: 'empty', data: {} }

      const stations = this.extractSearchStations(data)
      if (stations.length === 0) return { loadType: 'empty', data: {} }

      const tracks = stations
        .map((station) => this.buildTrack(station))
        .filter((track): track is IheartTrackData => track !== null)
        .slice(0, this.maxSearchResults)

      return tracks.length > 0
        ? { loadType: 'search', data: tracks }
        : { loadType: 'empty', data: {} }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'iHeart search failed.'
      logger('error', 'iHeart', `Search failed: ${message}`)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    try {
      const match = url.match(IHEART_PATTERN)
      const stationId = match?.[1]
      if (!stationId) return { loadType: 'empty', data: {} }

      return this.resolveById(stationId)
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message:
            error instanceof Error ? error.message : 'iHeart resolve failed.',
          severity: 'fault'
        }
      }
    }
  }

  public async resolveById(stationId: string): Promise<SourceResult> {
    const data = await this.requestJson(
      `${IHEART_API_V2}/content/liveStations/${stationId}`
    )

    if (!data) {
      return {
        loadType: 'error',
        exception: {
          message: `iHeart station ${stationId} not found.`,
          severity: 'common'
        }
      }
    }

    const station = this.extractStation(data)
    if (!station) {
      return {
        loadType: 'error',
        exception: {
          message: `iHeart station ${stationId} returned an unreadable payload.`,
          severity: 'fault'
        }
      }
    }

    const track = this.buildTrack(station)
    if (!track) {
      return {
        loadType: 'error',
        exception: {
          message: 'Failed to build track from station data.',
          severity: 'fault'
        }
      }
    }

    logger(
      'info',
      'iHeart',
      `Resolved station ${stationId}: ${track.info.title}`
    )
    return { loadType: 'track', data: track }
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    try {
      const streamUrl = await this.getStreamUrl(decodedTrack.identifier)

      if (!streamUrl) {
        return {
          exception: {
            message: `Could not resolve stream URL for iHeart station ${decodedTrack.identifier}.`,
            severity: 'fault'
          },
          url: '',
          protocol: 'http'
        }
      }

      const sourceManager = this.nodelink.sources as
        | IheartSourceManager
        | undefined
      if (!sourceManager) {
        return {
          exception: {
            message: 'Source manager is not available for iHeart delegation.',
            severity: 'fault'
          },
          url: '',
          protocol: 'http'
        }
      }

      const httpTrackInfo: TrackInfo = {
        ...decodedTrack,
        uri: streamUrl,
        sourceName: 'http'
      }

      return sourceManager.getTrackUrl(httpTrackInfo)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'iHeart getTrackUrl failed.'
      logger('error', 'iHeart', `getTrackUrl failed: ${message}`)
      return {
        exception: { message, severity: 'fault' },
        url: '',
        protocol: 'http'
      }
    }
  }

  public async loadStream(
    decodedTrack: TrackInfo,
    url?: string
  ): Promise<TrackStreamResult | SourceResult> {
    try {
      const streamUrl =
        url || (await this.getStreamUrl(decodedTrack.identifier))

      if (!streamUrl) {
        return {
          exception: {
            message: `Could not resolve stream URL for iHeart station ${decodedTrack.identifier}.`,
            severity: 'fault'
          }
        }
      }

      const sourceManager = this.nodelink.sources as
        | IheartSourceManager
        | undefined
      if (!sourceManager) {
        return {
          exception: {
            message:
              'Source manager is not available for iHeart stream delegation.',
            severity: 'fault'
          }
        }
      }

      const httpSource = sourceManager.getSource('http')
      if (!httpSource?.loadStream) {
        return {
          exception: {
            message: 'http source not available for stream delegation.',
            severity: 'fault'
          }
        }
      }

      const httpTrackInfo: TrackInfo = {
        ...decodedTrack,
        uri: streamUrl,
        sourceName: 'http'
      }

      return httpSource.loadStream(httpTrackInfo, streamUrl)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'iHeart loadStream failed.'
      logger('error', 'iHeart', `loadStream failed: ${message}`)
      return { exception: { message, severity: 'fault' } }
    }
  }

  private parseJsonBody(body: HttpRequestResult['body']): JsonRecord | null {
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      !Buffer.isBuffer(body)
    ) {
      return body as JsonRecord
    }

    const text = this.getTextBody({ body })
    if (!text) return null

    try {
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as JsonRecord)
        : null
    } catch {
      return null
    }
  }

  private getTextBody(
    response: Pick<HttpRequestResult, 'body'>
  ): string | null {
    if (typeof response.body === 'string') {
      return response.body
    }

    if (Buffer.isBuffer(response.body)) {
      return response.body.toString('utf8')
    }

    return null
  }

  private extractStation(payload: JsonRecord): IheartStation | null {
    const hits = this.getArray(payload, 'hits')
    const firstHit = hits[0] ? this.getRecordFromValue(hits[0]) : null
    const nestedStation = firstHit ? this.getRecord(firstHit, 'station') : null

    if (nestedStation) {
      return this.stationFromRecord(nestedStation)
    }

    if (firstHit) {
      return this.stationFromRecord(firstHit)
    }

    const station = this.getRecord(payload, 'station')
    return station
      ? this.stationFromRecord(station)
      : this.stationFromRecord(payload)
  }

  private extractSearchStations(payload: JsonRecord): IheartStation[] {
    const stations = this.getArray(payload, 'stations')
    if (stations.length > 0) {
      return stations
        .map((value) => this.getRecordFromValue(value))
        .filter((record): record is JsonRecord => record !== null)
        .map((record) => this.stationFromRecord(record))
        .filter((station): station is IheartStation => station !== null)
    }

    const results = this.getRecord(payload, 'results')
    const resultsStations = results ? this.getRecord(results, 'stations') : null
    const hits = resultsStations ? this.getArray(resultsStations, 'hits') : []

    return hits
      .map((value) => this.getRecordFromValue(value))
      .filter((record): record is JsonRecord => record !== null)
      .map((record) => this.getRecord(record, 'station') ?? record)
      .map((record) => this.stationFromRecord(record))
      .filter((station): station is IheartStation => station !== null)
  }

  private stationFromRecord(record: JsonRecord): IheartStation | null {
    const id = this.getString(record, 'id')
    const stationId = this.getString(record, 'stationId')

    if (!id && !stationId) {
      return null
    }

    const marketValues = this.getArray(record, 'markets')
    const genreValues = this.getArray(record, 'genres')
    const genreRecord = this.getRecord(record, 'genre')
    const streamsRecord = this.getRecord(record, 'streams')

    return {
      id,
      stationId,
      name: this.getString(record, 'name'),
      callLetters: this.getString(record, 'callLetters'),
      stationName: this.getString(record, 'stationName'),
      logo: this.getString(record, 'logo'),
      newThumbnailUrl: this.getString(record, 'newThumbnailUrl'),
      profileImage: this.getString(record, 'profileImage'),
      imageUrl: this.getString(record, 'imageUrl'),
      markets: marketValues
        .map((value) => this.getRecordFromValue(value))
        .filter((value): value is JsonRecord => value !== null)
        .map((value) => ({ cityName: this.getString(value, 'cityName') })),
      city: this.getString(record, 'city'),
      description: this.getString(record, 'description'),
      genres: genreValues
        .map((value) => this.getRecordFromValue(value))
        .filter((value): value is JsonRecord => value !== null)
        .map((value) => ({ name: this.getString(value, 'name') })),
      genre: genreRecord ? { name: this.getString(genreRecord, 'name') } : null,
      genreName: this.getString(record, 'genreName'),
      freq: this.getString(record, 'freq'),
      frequency: this.getString(record, 'frequency'),
      band: this.getString(record, 'band'),
      stateAbbreviation: this.getString(record, 'stateAbbreviation'),
      website: this.getString(record, 'website'),
      streams: this.getStringRecord(streamsRecord)
    }
  }

  private selectStreamUrl(streams: Record<string, string>): string | null {
    const preferredKeys = [
      'shoutcast_stream',
      'secure_mp3_pls_stream',
      'hls_stream',
      'mp3_pls_stream',
      'secure_hls_stream',
      'pivot_hls_stream'
    ]

    for (const key of preferredKeys) {
      const value = streams[key]
      if (value) return value
    }

    for (const value of Object.values(streams)) {
      if (value) return value
    }

    return null
  }

  private getRecord(record: JsonRecord, key: string): JsonRecord | null {
    return this.getRecordFromValue(record[key])
  }

  private getRecordFromValue(value?: JsonValue): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as JsonRecord)
      : null
  }

  private getArray(record: JsonRecord, key: string): JsonValue[] {
    const value = record[key]
    return Array.isArray(value) ? value : []
  }

  private getString(record: JsonRecord, key: string): string | null {
    const value = record[key]

    if (typeof value === 'string') {
      return value
    }

    if (typeof value === 'number') {
      return String(value)
    }

    return null
  }

  private getStringRecord(record: JsonRecord | null): Record<string, string> {
    if (!record) return {}

    const values: Record<string, string> = {}

    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string') {
        values[key] = value
      } else if (typeof value === 'number') {
        values[key] = String(value)
      }
    }

    return values
  }
}
