import type {
  SourceInstance,
  SourceResult,
  TrackData,
  TrackInfo,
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

const GENIUS_HEADERS: HttpRequestHeaders = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.5',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache'
}
const GENIUS_PATTERN =
  /^https?:\/\/(?:www\.)?genius\.com\/(?:(?:videos|a)\/)?(?!(?:videos|a)(?:[/?#]|$))([\w-]+)\/?(?:[?#].*)?$/
const PRELOADED_STATE_REGEX =
  /<script[^>]*>\s*window\.__PRELOADED_STATE__\s*=\s*JSON\.parse\((.+?)\);\s*<\/script>/s

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface GeniusTrackingEntry {
  key: string | null

  value: string | null
}

interface GeniusMediaEntry {
  type: string | null

  url: string | null

  provider: string | null
}

interface GeniusSongData {
  media: GeniusMediaEntry[]

  headerImageUrl: string | null

  songArtImageUrl: string | null
}

interface GeniusSongPage {
  song: string | null

  trackingData: GeniusTrackingEntry[]
}

interface GeniusPreloadedState {
  songPage: GeniusSongPage | null

  songs: Record<string, GeniusSongData>
}

interface GeniusTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: string | null
}

interface GeniusTrackPluginInfo {
  [x: string]: unknown
  provider?: string
}

interface GeniusTrackData {
  encoded: string

  info: GeniusTrackInfo

  pluginInfo: GeniusTrackPluginInfo | Record<string, unknown>
}

interface GeniusPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo: Record<string, unknown>

  tracks: GeniusTrackData[]
}

interface GeniusTrackReference {
  info: TrackInfo
}

interface GeniusTrackCollection {
  tracks: GeniusTrackReference[]
}

interface GeniusSourceManager {
  resolve: (url: string) => Promise<SourceResult>

  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>

  searchWithDefault: (query: string) => Promise<SourceResult>
}

export default class GeniusSource implements SourceInstance {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'genius.track.resolve',
      name: 'Genius Song URL resolution',
      input: {
        type: 'resolve',
        value: 'https://genius.com/Queen-bohemian-rhapsody-lyrics'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Bohemian Rhapsody' },
          sourceName: { op: 'equals', value: 'genius' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly patterns: RegExp[]

  public readonly searchTerms: string[]

  public readonly priority: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.patterns = [GENIUS_PATTERN]
    this.searchTerms = []
    this.priority = 100
    this.streamCapabilities = {
      isMirror: true,
      protocols: ['http'],
      formats: ['arbitrary']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded Genius source (Video/Audio/Article).')
    return true
  }

  public async search(_query: string): Promise<SourceResult> {
    return { loadType: 'empty', data: {} }
  }

  public isLinkMatch(link: string): boolean {
    return this.parseGeniusUrl(link) !== null
  }

  public async resolve(url: string): Promise<SourceResult> {
    const targetUrl = this.parseGeniusUrl(url)
    if (!targetUrl) {
      return { loadType: 'empty', data: {} }
    }

    try {
      const { body, error, statusCode } = await http1makeRequest(
        targetUrl.href,
        {
          method: 'GET',
          headers: GENIUS_HEADERS,
          disableBodyCompression: true,
          shouldFollowRedirect: (nextUrl) => this.isGeniusUrl(nextUrl)
        }
      )

      if (error || statusCode !== 200) {
        throw new Error(error ?? `Genius returned status ${statusCode}`)
      }

      const html = this.getTextBody({ body })
      if (!html) {
        throw new Error('Genius returned an unreadable response body')
      }

      const songInfo = this.extractPreloadedState(html)
      if (!songInfo) {
        throw new Error('Could not extract Genius metadata')
      }

      const songPage = songInfo.songPage
      const songId = songPage?.song

      if (!songId) {
        throw new Error('Song ID not found in extracted data')
      }

      const title =
        this.getTrackingValue(songPage.trackingData, 'Title') ?? 'Unknown Title'
      const artist =
        this.getTrackingValue(songPage.trackingData, 'Primary Artist') ??
        'Unknown Artist'

      const songData = this.getSongData(songInfo.songs, songId)
      if (!songData) {
        throw new Error('Song data not found in entities')
      }

      const artworkUrl = songData.headerImageUrl ?? songData.songArtImageUrl
      const tracks: GeniusTrackData[] = []

      for (const media of songData.media) {
        if ((media.type !== 'video' && media.type !== 'audio') || !media.url) {
          continue
        }

        const baseTrackInfo = this.createTrackInfo({
          identifier: media.url,
          title: `${title} (${media.provider ?? 'media'})`,
          author: artist,
          uri: media.url,
          artworkUrl,
          length: 0,
          isSeekable: true,
          isStream: false
        })

        const enrichedTrackInfo = await this.enrichTrackInfo(
          baseTrackInfo,
          media.url
        )

        tracks.push({
          encoded: encodeTrack(enrichedTrackInfo),
          info: enrichedTrackInfo,
          pluginInfo: media.provider ? { provider: media.provider } : {}
        })
      }

      if (tracks.length === 0) {
        const fallbackTrack = this.createTrackInfo({
          identifier: `genius:${songId}`,
          title,
          author: artist,
          uri: targetUrl.href,
          artworkUrl,
          length: 0,
          isSeekable: true,
          isStream: false
        })

        tracks.push({
          encoded: encodeTrack(fallbackTrack),
          info: fallbackTrack,
          pluginInfo: {} as Record<string, unknown>
        })
      }

      const playlist: GeniusPlaylistData = {
        info: {
          name: `${title} - ${artist} (Genius)`,
          selectedTrack: 0
        },
        pluginInfo: {} as Record<string, unknown>,
        tracks
      }

      return { loadType: 'playlist', data: playlist }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const slugMatch = targetUrl.href.match(GENIUS_PATTERN)
      const slug = slugMatch?.[1]
      if (slug) {
        logger(
          'warn',
          'Genius',
          `Direct HTML resolution failed (${message}), deriving track from URL slug: ${slug}`
        )
        const cleanTitle = slug
          .replace(/-lyrics$/i, '')
          .replace(/-/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase())

        const fallbackTrack = this.createTrackInfo({
          identifier: `genius:${slug}`,
          title: cleanTitle,
          author: 'Genius',
          uri: targetUrl.href,
          artworkUrl: null,
          length: 0,
          isSeekable: true,
          isStream: false
        })

        const playlist: GeniusPlaylistData = {
          info: {
            name: `${cleanTitle} (Genius)`,
            selectedTrack: 0
          },
          pluginInfo: {} as Record<string, unknown>,
          tracks: [
            {
              encoded: encodeTrack(fallbackTrack),
              info: fallbackTrack,
              pluginInfo: {} as Record<string, unknown>
            }
          ]
        }

        return { loadType: 'playlist', data: playlist }
      }

      logger('error', 'Genius', `Error resolving URL: ${message}`)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return {
        url: '',
        protocol: 'http',
        format: 'arbitrary',
        exception: {
          message: 'Source manager is not available for Genius resolution.',
          severity: 'fault'
        }
      }
    }

    if (decodedTrack.uri.startsWith('http')) {
      try {
        const result = await sourceManager.resolve(decodedTrack.uri)
        const targetTrack = this.extractTrackReferenceFromSourceResult(result)

        if (targetTrack) {
          const streamInfo = await sourceManager.getTrackUrl(targetTrack.info)
          return {
            newTrack: targetTrack as unknown as TrackData,
            ...streamInfo
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger(
          'debug',
          'Genius',
          `Direct resolve failed for ${decodedTrack.uri}: ${message}`
        )
      }
    }

    try {
      const query =
        decodedTrack.author && decodedTrack.author !== 'Genius'
          ? `${decodedTrack.title} ${decodedTrack.author}`
          : decodedTrack.title
      const searchResult = await sourceManager.searchWithDefault(query)
      const candidates = this.extractSearchCandidates(searchResult)

      if (candidates.length === 0) {
        return {
          url: '',
          protocol: 'http',
          format: 'arbitrary',
          exception: {
            message: 'No alternative stream found via default search.',
            severity: 'fault'
          }
        }
      }

      const bestMatch = this.findBestMatch(candidates, decodedTrack)
      if (!bestMatch) {
        return {
          url: '',
          protocol: 'http',
          format: 'arbitrary',
          exception: {
            message: 'No suitable alternative stream found after filtering.',
            severity: 'fault'
          }
        }
      }

      const streamInfo = await sourceManager.getTrackUrl(bestMatch.info)
      return { newTrack: bestMatch as unknown as TrackData, ...streamInfo }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        url: '',
        protocol: 'http',
        format: 'arbitrary',
        exception: {
          message,
          severity: 'fault'
        }
      }
    }
  }

  private createTrackInfo(input: {
    identifier: string

    title: string

    author: string

    uri: string

    artworkUrl: string | null

    length: number

    isSeekable: boolean

    isStream: boolean
  }): GeniusTrackInfo {
    return {
      identifier: input.identifier,
      isSeekable: input.isSeekable,
      author: input.author,
      length: input.length,
      isStream: input.isStream,
      position: 0,
      title: input.title,
      uri: input.uri,
      artworkUrl: input.artworkUrl,
      isrc: null,
      sourceName: 'genius',
      details: []
    }
  }

  private async enrichTrackInfo(
    trackInfo: GeniusTrackInfo,
    mediaUrl: string
  ): Promise<GeniusTrackInfo> {
    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return trackInfo
    }

    try {
      const result = await sourceManager.resolve(mediaUrl)
      const targetTrack = this.extractTrackReferenceFromSourceResult(result)
      if (!targetTrack) {
        return trackInfo
      }

      return {
        ...trackInfo,
        title: targetTrack.info.title,
        author: targetTrack.info.author,
        length: targetTrack.info.length,
        isStream: targetTrack.info.isStream,
        isSeekable: targetTrack.info.isSeekable,
        artworkUrl: targetTrack.info.artworkUrl ?? trackInfo.artworkUrl,
        isrc: targetTrack.info.isrc ?? null
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger(
        'debug',
        'Genius',
        `Failed to resolve media URL ${mediaUrl}: ${message}; using basic info.`
      )
      return trackInfo
    }
  }

  private parseGeniusUrl(rawUrl: string): URL | null {
    try {
      const parsed = new URL(rawUrl)
      return this.isGeniusUrl(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  private isGeniusUrl(url: URL): boolean {
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      (url.hostname === 'genius.com' || url.hostname === 'www.genius.com') &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      GENIUS_PATTERN.test(url.href)
    )
  }

  private extractPreloadedState(html: string): GeniusPreloadedState | null {
    const scriptMatch = html.match(PRELOADED_STATE_REGEX)
    const jsonParseArg = scriptMatch?.[1]

    if (!jsonParseArg) {
      return null
    }

    try {
      const payload = this.parsePreloadedJson(jsonParseArg)
      return payload ? this.toPreloadedState(payload) : null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger('debug', 'Genius', `Failed to parse preloaded state: ${message}`)
      return null
    }
  }

  private parsePreloadedJson(rawArgument: string): JsonValue | null {
    const literal = rawArgument.trim()
    const quote = literal[0]
    if (
      (quote !== "'" && quote !== '"') ||
      literal.length < 2 ||
      literal[literal.length - 1] !== quote
    ) {
      return null
    }

    let hasUnescapedQuote = false
    const normalized = literal.slice(1, -1).replace(/\\.|['"]/g, (token) => {
      if (token === quote) {
        hasUnescapedQuote = true
        return token
      }
      if (token === "\\'") {
        return "'"
      }
      if (token === '"') {
        return '\\"'
      }
      return token
    })

    if (hasUnescapedQuote) {
      return null
    }

    const serializedJson = JSON.parse(`"${normalized}"`) as JsonValue
    if (typeof serializedJson !== 'string') {
      return null
    }

    return JSON.parse(serializedJson) as JsonValue
  }

  private toPreloadedState(value: JsonValue): GeniusPreloadedState | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    const songPageRecord = this.getRecord(record, 'songPage')
    const entitiesRecord = this.getRecord(record, 'entities')
    const songsRecord = entitiesRecord
      ? this.getRecord(entitiesRecord, 'songs')
      : null

    const songs: Record<string, GeniusSongData> = {}

    if (songsRecord) {
      for (const [key, songValue] of Object.entries(songsRecord)) {
        const songData = this.toSongData(songValue)
        if (songData) {
          songs[key] = songData
        }
      }
    }

    return {
      songPage: songPageRecord ? this.toSongPage(songPageRecord) : null,
      songs
    }
  }

  private toSongPage(record: JsonRecord): GeniusSongPage {
    return {
      song: this.getString(record, 'song'),
      trackingData: this.getTrackingEntries(
        this.getValue(record, 'trackingData')
      )
    }
  }

  private toSongData(value: JsonValue | undefined): GeniusSongData | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    const mediaValues = this.getArray(record, 'media')

    return {
      media: mediaValues
        .map((entry) => this.toMediaEntry(entry))
        .filter((entry): entry is GeniusMediaEntry => entry !== null),
      headerImageUrl: this.getString(record, 'headerImageUrl'),
      songArtImageUrl: this.getString(record, 'songArtImageUrl')
    }
  }

  private toMediaEntry(value: JsonValue): GeniusMediaEntry | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    return {
      type: this.getString(record, 'type'),
      url: this.getString(record, 'url'),
      provider: this.getString(record, 'provider')
    }
  }

  private getTrackingEntries(
    value: JsonValue | undefined
  ): GeniusTrackingEntry[] {
    if (!Array.isArray(value)) {
      return []
    }

    return value
      .map((entry) => this.getRecordFromValue(entry))
      .filter((entry): entry is JsonRecord => entry !== null)
      .map((entry) => ({
        key: this.getString(entry, 'key'),
        value: this.getString(entry, 'value')
      }))
  }

  private getTrackingValue(
    entries: GeniusTrackingEntry[],
    key: string
  ): string | null {
    const entry = entries.find((item) => item.key === key)
    return entry?.value ?? null
  }

  private getSongData(
    songs: Record<string, GeniusSongData>,
    songId: string
  ): GeniusSongData | null {
    const directMatch = songs[songId]
    if (directMatch) {
      return directMatch
    }

    const firstKey = Object.keys(songs)[0]
    return firstKey ? (songs[firstKey] ?? null) : null
  }

  private extractTrackReferenceFromSourceResult(
    result: SourceResult
  ): GeniusTrackReference | null {
    if (result.loadType === 'track') {
      const trackData = result.data as unknown as
        | JsonValue
        | GeniusTrackReference
        | undefined
      if (this.isTrackReference(trackData)) {
        return trackData
      }
    }

    if (result.loadType === 'playlist') {
      const playlistData = result.data as unknown as
        | JsonValue
        | GeniusTrackCollection
        | undefined
      if (
        this.isTrackCollection(playlistData) &&
        playlistData.tracks.length > 0
      ) {
        return playlistData.tracks[0] ?? null
      }
    }

    return null
  }

  private extractSearchCandidates(
    result: SourceResult
  ): GeniusTrackReference[] {
    if (result.loadType !== 'search') {
      return []
    }

    const resultData = result.data as
      | GeniusTrackReference[]
      | JsonValue
      | undefined

    if (
      Array.isArray(resultData) &&
      resultData.every((item) => this.isTrackReference(item))
    ) {
      return resultData
    }

    return []
  }

  private findBestMatch(
    list: GeniusTrackReference[],
    original: TrackInfo
  ): GeniusTrackReference | null {
    const normalizedOriginalTitle = this.normalize(original.title)
    const normalizedOriginalAuthor = this.normalize(original.author)

    const scoredCandidates = list
      .map((item) => {
        const normalizedItemTitle = this.normalize(item.info.title)
        const normalizedItemAuthor = this.normalize(item.info.author)
        let score = 0

        if (
          normalizedItemTitle.includes(normalizedOriginalTitle) ||
          normalizedOriginalTitle.includes(normalizedItemTitle)
        ) {
          score += 100
        }

        if (
          normalizedItemAuthor.includes(normalizedOriginalAuthor) ||
          normalizedOriginalAuthor.includes(normalizedItemAuthor)
        ) {
          score += 100
        }

        return { item, score }
      })
      .filter((candidate) => candidate.score >= 0)

    if (scoredCandidates.length === 0) {
      return null
    }

    scoredCandidates.sort((left, right) => right.score - left.score)
    return scoredCandidates[0]?.item ?? null
  }

  private normalize(value?: string | null): string {
    if (!value) {
      return ''
    }

    return value
      .toLowerCase()
      .replace(/feat\.?/g, '')
      .replace(/ft\.?/g, '')
      .replace(/(\s*\(.*\)\s*)/g, '')
      .replace(/[^\w\s]/g, '')
      .trim()
  }

  private getSourceManager(): GeniusSourceManager | null {
    const sourceManager = this.nodelink.sources as
      | GeniusSourceManager
      | undefined
    return sourceManager ?? null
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

  private getRecord(record: JsonRecord, key: string): JsonRecord | null {
    return this.getRecordFromValue(record[key])
  }

  private getRecordFromValue(value?: JsonValue): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as JsonRecord)
      : null
  }

  private getArray(record: JsonRecord, key: string): JsonValue[] {
    const value = this.getValue(record, key)
    return Array.isArray(value) ? value : []
  }

  private getValue(record: JsonRecord, key: string): JsonValue | undefined {
    return record[key]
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

  private isTrackInfo(
    value: JsonValue | TrackInfo | undefined
  ): value is TrackInfo {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    const identifier = this.getValue(record, 'identifier')
    const title = this.getValue(record, 'title')
    const author = this.getValue(record, 'author')
    const length = this.getValue(record, 'length')
    const isSeekable = this.getValue(record, 'isSeekable')
    const isStream = this.getValue(record, 'isStream')
    const position = this.getValue(record, 'position')
    const uri = this.getValue(record, 'uri')
    const sourceName = this.getValue(record, 'sourceName')

    return (
      typeof identifier === 'string' &&
      typeof title === 'string' &&
      typeof author === 'string' &&
      typeof length === 'number' &&
      typeof isSeekable === 'boolean' &&
      typeof isStream === 'boolean' &&
      typeof position === 'number' &&
      typeof uri === 'string' &&
      typeof sourceName === 'string'
    )
  }

  private isTrackReference(
    value: JsonValue | GeniusTrackReference | undefined
  ): value is GeniusTrackReference {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    return this.isTrackInfo(
      this.getValue(record, 'info') as JsonValue | undefined
    )
  }

  private isTrackCollection(
    value: JsonValue | GeniusTrackCollection | undefined
  ): value is GeniusTrackCollection {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    const tracks = this.getValue(record, 'tracks')
    return (
      Array.isArray(tracks) &&
      tracks.every((track) => this.isTrackReference(track as JsonValue))
    )
  }
}
