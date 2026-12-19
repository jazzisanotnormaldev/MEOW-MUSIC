import type {
  SourceResult,
  TrackData,
  TrackInfo,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  BestMatchCandidate,
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import {
  encodeTrack,
  getBestMatch,
  http1makeRequest,
  logger
} from '../utils.ts'

const SHAZAM_PATTERN =
  /^https?:\/\/(?:www\.)?shazam\.com\/(?:song|track)\/\d+(?:\/[^/?#]+)?\/?(?:[?#].*)?$/i
const APPLE_CATALOG_SEARCH_BASE =
  'https://api.music.apple.com/v1/catalog/US/search'
const APPLE_CATALOG_SONG_BASE =
  'https://api.music.apple.com/v1/catalog/US/songs'
const APPLE_MUSIC_BROWSE_URL = 'https://music.apple.com/us/browse'

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface ShazamSourceConfig {
  allowExplicit?: boolean
}

interface ShazamRuntimeOptions {
  maxSearchResults?: number
  search?: {
    maxResults?: number
  }

  sources?: {
    shazam?: ShazamSourceConfig
  }
}

interface ShazamArtwork {
  url: string | null

  width: string | number | null

  height: string | number | null
}

interface ShazamSongAttributes {
  artistName: string | null

  durationInMillis: number | null

  name: string | null

  url: string | null

  artwork: ShazamArtwork | null

  contentRating: string | null

  isrc: string | null
}

interface ShazamSongItem {
  id: string | null

  attributes: ShazamSongAttributes | null
}

interface ShazamTrackPluginInfo {
  [x: string]: unknown
  appleMusicUrl?: string
}

interface ShazamTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: string | null
}

interface ShazamTrackData extends BestMatchCandidate {
  encoded: string

  info: ShazamTrackInfo

  pluginInfo: ShazamTrackPluginInfo | Record<string, unknown>
}

interface ShazamSourceManager {
  search: (sourceTerm: string, query: string) => Promise<SourceResult>

  searchWithDefault: (query: string) => Promise<SourceResult>

  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>
}

export default class ShazamSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'shazam.track.resolve',
      name: 'Shazam Track URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.shazam.com/song/617154366/get-lucky'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          author: { op: 'matches', value: 'Daft Punk' },
          sourceName: { op: 'equals', value: 'shazam' }
        }
      }
    },
    {
      id: 'shazam.search.shsearch',
      name: 'Shazam Search query (shsearch:)',
      input: {
        type: 'search',
        searchType: 'shsearch',
        value: 'Daft Punk Get Lucky'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          sourceName: { op: 'equals', value: 'shazam' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly searchTerms: string[]

  public readonly patterns: RegExp[]

  public readonly priority: number

  public allowExplicit: boolean

  private mediaApiToken: string | null = null

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.searchTerms = ['shsearch', 'szsearch']
    this.patterns = [SHAZAM_PATTERN]
    this.priority = 90
    this.allowExplicit = true
    this.streamCapabilities = { isMirror: true }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private getConfig(): ShazamSourceConfig {
    const options = this.nodelink.options as ShazamRuntimeOptions
    const config = options.sources?.shazam

    return {
      allowExplicit:
        typeof config?.allowExplicit === 'boolean'
          ? config.allowExplicit
          : undefined
    }
  }

  private getMaxSearchResults(): number {
    const options = this.nodelink.options as ShazamRuntimeOptions
    const limit = options.search?.maxResults

    return typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? limit
      : 10
  }

  public async setup(): Promise<boolean> {
    const shazamConfig = this.getConfig()
    this.allowExplicit = shazamConfig.allowExplicit ?? true
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    try {
      const normalizedQuery = query.trim()
      if (!normalizedQuery) {
        return { loadType: 'empty', data: {} }
      }

      const token = await this.getMediaApiToken()
      if (!token) {
        return { loadType: 'empty', data: {} }
      }

      const limit = this.getMaxSearchResults()
      const url =
        `${APPLE_CATALOG_SEARCH_BASE}?types=songs&term=${encodeURIComponent(normalizedQuery)}` +
        `&limit=${limit}`

      const { body, statusCode, error } = await http1makeRequest(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          Origin: 'https://music.apple.com'
        }
      })
      if (error || statusCode !== 200) {
        return { loadType: 'empty', data: {} }
      }

      const songs = this.extractSearchSongs(body)
      if (songs.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const tracks: ShazamTrackData[] = []
      for (const item of songs) {
        const track = this.buildTrack(item)
        if (track) {
          tracks.push(track)
        }
      }

      return tracks.length > 0
        ? { loadType: 'search', data: tracks }
        : { loadType: 'empty', data: {} }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger('error', 'Shazam', `Search failed for ${query}: ${message}`)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    try {
      if (!this.patterns.some((pattern) => pattern.test(url))) {
        return { loadType: 'empty', data: {} }
      }

      const cleanUrl = url.replace(/[?#].*$/, '').replace(/\/$/, '')
      const match = cleanUrl.match(/\/(?:song|track)\/(\d+)(?:\/[^/?#]+)?$/)
      const identifier = match?.[1]
      if (!identifier) {
        return { loadType: 'empty', data: {} }
      }

      const appleSong = await this.fetchAppleSongById(identifier)
      if (appleSong) {
        const appleMusicUrl = appleSong.attributes?.url
        const track = this.buildTrack(
          appleSong,
          cleanUrl,
          appleMusicUrl ? { appleMusicUrl } : {}
        )
        if (track) {
          return { loadType: 'track', data: track }
        }
      }

      return (
        (await this.resolveViaSlugSearch(url)) ?? {
          loadType: 'empty',
          data: {}
        }
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger('error', 'Shazam', `Failed to resolve ${url}: ${message}`)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async getMediaApiToken(): Promise<string | null> {
    if (this.mediaApiToken) {
      return this.mediaApiToken
    }

    const cachedToken = this.nodelink.credentialManager?.get<string>(
      'apple_media_api_token'
    )
    if (cachedToken) {
      this.mediaApiToken = cachedToken
      return cachedToken
    }

    try {
      const { body: html, statusCode } = await http1makeRequest(
        APPLE_MUSIC_BROWSE_URL
      )
      if (statusCode !== 200 || typeof html !== 'string') {
        return null
      }

      const scriptMatch = html.match(
        /<script\s+type="module"\s+crossorigin\s+src="([^"]+)"/
      )
      if (!scriptMatch?.[1]) {
        return null
      }

      const { body: jsData, statusCode: jsStatus } = await http1makeRequest(
        `https://music.apple.com${scriptMatch[1]}`
      )
      if (jsStatus !== 200 || typeof jsData !== 'string') {
        return null
      }

      const tokenMatch = jsData.match(
        /(?<token>(ey[\w-]+)\.([\w-]+)\.([\w-]+))/
      )
      const token = tokenMatch?.groups?.token
      if (!token) {
        return null
      }

      this.mediaApiToken = token
      this.nodelink.credentialManager?.set(
        'apple_media_api_token',
        token,
        24 * 60 * 60 * 1000
      )
      return token
    } catch {
      return null
    }
  }

  private async fetchAppleSongById(
    identifier: string
  ): Promise<ShazamSongItem | null> {
    const token = await this.getMediaApiToken()
    if (!token) {
      return null
    }

    const { body, statusCode, error } = await http1makeRequest(
      `${APPLE_CATALOG_SONG_BASE}/${encodeURIComponent(identifier)}?l=en-us`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          Origin: 'https://music.apple.com'
        }
      }
    )

    if (statusCode === 401) {
      this.mediaApiToken = null
      return null
    }

    if (error || statusCode !== 200) {
      return null
    }

    const payload = this.parseJsonBody(body)
    const items = payload ? this.getArray(payload, 'data') : []
    for (const item of items) {
      const song = this.toSongItem(item)
      if (song?.id === identifier && song.attributes) {
        return song
      }
    }

    return null
  }

  private async resolveViaSlugSearch(
    url: string
  ): Promise<SourceResult | null> {
    try {
      const token = await this.getMediaApiToken()
      if (!token) {
        return null
      }

      const pathParts = new URL(url).pathname.split('/').filter(Boolean)
      const identifier = pathParts[1]
      const slug = pathParts[2]
      if (!identifier || !slug) return null

      const searchTerm = decodeURIComponent(slug).replace(/[-_]+/g, ' ')
      const searchUrl =
        `${APPLE_CATALOG_SEARCH_BASE}?limit=5&types=songs&term=` +
        encodeURIComponent(searchTerm)

      const searchRes = await http1makeRequest(searchUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          Origin: 'https://music.apple.com'
        }
      })

      if (!searchRes.error && searchRes.statusCode === 200) {
        const song = this.extractSearchSongs(searchRes.body).find(
          (s) => s.id === identifier
        )
        if (song) {
          const track = this.buildTrack(song)
          if (track) return { loadType: 'track', data: track }
        }
      }

      return null
    } catch {
      return null
    }
  }

  public async getTrackUrl(
    decodedTrack: TrackInfo
  ): Promise<TrackUrlResult | SourceResult> {
    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return {
        loadType: 'error',
        exception: {
          message: 'Source manager is not available for Shazam resolution.',
          severity: 'fault'
        }
      }
    }

    try {
      const query = `${decodedTrack.title} ${decodedTrack.author}`
      let searchResult = await sourceManager.searchWithDefault(
        decodedTrack.isrc ? `"${decodedTrack.isrc}"` : query
      )
      let searchTracks = this.extractTrackArray(searchResult)

      if (searchTracks.length === 0) {
        searchResult = await sourceManager.searchWithDefault(query)
        searchTracks = this.extractTrackArray(searchResult)
      }

      if (searchTracks.length === 0) {
        return {
          loadType: 'error',
          exception: { message: 'No alternative found.', severity: 'fault' }
        }
      }

      const bestMatchCandidate = getBestMatch(searchTracks, decodedTrack, {
        allowExplicit: this.allowExplicit
      })
      const bestMatch = bestMatchCandidate
        ? this.findTrackDataByCandidate(searchTracks, bestMatchCandidate)
        : null

      if (!bestMatch) {
        return {
          loadType: 'error',
          exception: { message: 'No suitable match.', severity: 'fault' }
        }
      }

      const stream = await sourceManager.getTrackUrl(bestMatch.info)
      return { newTrack: bestMatch, ...stream }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger('error', 'Shazam', `Failed to get track URL: ${message}`)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private buildTrack(
    item: ShazamSongItem,
    uri?: string,
    pluginInfo: ShazamTrackPluginInfo | Record<string, unknown> = {}
  ): ShazamTrackData | null {
    if (!item.id || !item.attributes) {
      return null
    }

    const attributes = item.attributes
    const artwork = this.parseArtwork(attributes.artwork)
    const isExplicit = attributes.contentRating === 'explicit'

    let trackUri = uri ?? attributes.url ?? ''
    if (!uri && trackUri) {
      trackUri += `${trackUri.includes('?') ? '&' : '?'}explicit=${String(isExplicit)}`
    }

    return this.createTrack(
      {
        identifier: item.id,
        author: attributes.artistName || 'Unknown',
        length: attributes.durationInMillis ?? 0,
        title: attributes.name || 'Unknown',
        uri: trackUri,
        artworkUrl: artwork,
        isrc: attributes.isrc
      },
      pluginInfo
    )
  }

  private createTrack(
    input: {
      identifier: string

      author: string

      length: number

      title: string

      uri: string

      artworkUrl: string | null

      isrc: string | null
    },
    pluginInfo: ShazamTrackPluginInfo | Record<string, unknown> = {}
  ): ShazamTrackData {
    const info: ShazamTrackInfo = {
      identifier: input.identifier,
      isSeekable: true,
      author: input.author,
      length: input.length,
      isStream: false,
      position: 0,
      title: input.title,
      uri: input.uri,
      artworkUrl: input.artworkUrl,
      isrc: input.isrc,
      sourceName: 'shazam',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo
    }
  }

  private extractSearchSongs(
    body: HttpRequestResult['body']
  ): ShazamSongItem[] {
    const payload = this.parseJsonBody(body)
    if (!payload) {
      return []
    }

    const results = this.getRecord(payload, 'results')
    const songs = results ? this.getRecord(results, 'songs') : null
    const data = songs ? this.getArray(songs, 'data') : []

    const songsList: ShazamSongItem[] = []
    for (const value of data) {
      const item = this.toSongItem(value)
      if (item) {
        songsList.push(item)
      }
    }
    return songsList
  }

  private toSongItem(value: JsonValue): ShazamSongItem | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    const attributesRecord = this.getRecord(record, 'attributes')
    const attributes = attributesRecord
      ? this.toSongAttributes(attributesRecord)
      : null

    return {
      id: this.getString(record, 'id'),
      attributes
    }
  }

  private toSongAttributes(record: JsonRecord): ShazamSongAttributes {
    return {
      artistName: this.getString(record, 'artistName'),
      durationInMillis: this.getNumber(record, 'durationInMillis'),
      name: this.getString(record, 'name'),
      url: this.getString(record, 'url'),
      artwork: this.toArtwork(this.getValue(record, 'artwork')),
      contentRating: this.getString(record, 'contentRating'),
      isrc: this.getString(record, 'isrc')
    }
  }

  private toArtwork(value?: JsonValue): ShazamArtwork | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    return {
      url: this.getString(record, 'url'),
      width: this.getString(record, 'width') ?? this.getNumber(record, 'width'),
      height:
        this.getString(record, 'height') ?? this.getNumber(record, 'height')
    }
  }

  private parseArtwork(artworkData: ShazamArtwork | null): string | null {
    if (
      !artworkData?.url ||
      artworkData.width === null ||
      artworkData.height === null
    ) {
      return null
    }

    return artworkData.url
      .replace('{w}', String(artworkData.width))
      .replace('{h}', String(artworkData.height))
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

    if (response.body instanceof Uint8Array) {
      return Buffer.from(response.body).toString('utf8')
    }

    return null
  }

  private parseJsonBody(body: HttpRequestResult['body']): JsonRecord | null {
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      !Buffer.isBuffer(body) &&
      !(body instanceof Uint8Array)
    ) {
      return body as JsonRecord
    }

    const textBody = this.getTextBody({ body })
    if (!textBody) {
      return null
    }

    try {
      const parsed = JSON.parse(textBody)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as JsonRecord)
        : null
    } catch {
      return null
    }
  }

  private getSourceManager(): ShazamSourceManager | null {
    const sourceManager = this.nodelink.sources as
      | ShazamSourceManager
      | undefined
    return sourceManager ?? null
  }

  private getRecord(record: JsonRecord, key: string): JsonRecord | null {
    return this.getRecordFromValue(record[key])
  }

  private getRecordFromValue(value?: JsonValue): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as JsonRecord)
      : null
  }

  private getValue(record: JsonRecord, key: string): JsonValue | undefined {
    return record[key]
  }

  private getArray(record: JsonRecord, key: string): JsonValue[] {
    const value = this.getValue(record, key)
    return Array.isArray(value) ? value : []
  }

  private getString(record: JsonRecord, key: string): string | null {
    const value = this.getValue(record, key)

    if (typeof value === 'string') {
      return value
    }

    if (typeof value === 'number') {
      return String(value)
    }

    return null
  }

  private getNumber(record: JsonRecord, key: string): number | null {
    const value = this.getValue(record, key)
    return typeof value === 'number' ? value : null
  }

  private extractTrackArray(result: SourceResult): ShazamTrackData[] {
    if (result.loadType === 'search') {
      const resultData = result.data
      if (
        Array.isArray(resultData) &&
        resultData.every((item) => this.isTrackData(item))
      ) {
        return resultData as ShazamTrackData[]
      }
    }

    if (result.loadType === 'track') {
      const singleTrack = result.data as ShazamTrackData | undefined
      if (this.isTrackData(singleTrack)) {
        return [singleTrack]
      }
    }

    return []
  }

  private isTrackData(
    value: JsonValue | ShazamTrackData | TrackData | undefined
  ): value is ShazamTrackData {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    const encoded = this.getValue(record, 'encoded')
    const info = this.getRecord(record, 'info')
    const title = info ? this.getValue(info, 'title') : undefined
    const author = info ? this.getValue(info, 'author') : undefined
    const length = info ? this.getValue(info, 'length') : undefined
    const uri = info ? this.getValue(info, 'uri') : undefined

    return (
      typeof encoded === 'string' &&
      !!info &&
      typeof title === 'string' &&
      typeof author === 'string' &&
      typeof length === 'number' &&
      typeof uri === 'string'
    )
  }

  private findTrackDataByCandidate(
    tracks: ShazamTrackData[],
    candidate: BestMatchCandidate
  ): ShazamTrackData | null {
    return (
      tracks.find(
        (track) =>
          track.info.title === candidate.info.title &&
          track.info.author === candidate.info.author &&
          track.info.uri === candidate.info.uri
      ) ?? null
    )
  }
}
