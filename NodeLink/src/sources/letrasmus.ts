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
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import {
  encodeTrack,
  getBestMatch,
  http1makeRequest,
  logger
} from '../utils.ts'

const LETRAS_PATTERN =
  /^https?:\/\/(?:www\.)?letras\.(?:mus\.br|com)\/[a-z0-9-]+\/[^/]+\/?/i
const ARTIST_PATTERN =
  /^https?:\/\/(?:www\.)?letras\.(?:mus\.br|com)\/([a-z0-9-]+)\//i
const SOLR_ENDPOINT = 'https://solr.sscdn.co/letras/m1/'
const RECOMMENDATION_ENDPOINT = 'https://api.letras.mus.br/v2/playlists/radio'

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface LetrasRuntimeOptions {
  maxSearchResults?: number
  search?: {
    maxResults?: number
  }
}

interface LetrasOmqLyric {
  Name?: string

  Artist?: string

  YoutubeID?: string
}

interface LetrasSolrDoc {
  t?: string | null

  dns?: string | null

  url?: string | null

  art?: string | null

  txt?: string | null

  img?: string | null

  imgm?: string | null
}

interface LetrasRecommendationItem {
  DNS?: string | null

  URL?: string | null

  Artist?: string | null

  Name?: string | null
}

interface LetrasTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface LetrasTrackData extends BestMatchCandidate {
  encoded: string

  info: LetrasTrackInfo

  pluginInfo: Record<string, unknown>
}

interface LetrasSourceManager {
  resolve: (url: string) => Promise<SourceResult>

  search: (sourceTerm: string, query: string) => Promise<SourceResult>

  searchWithDefault: (query: string) => Promise<SourceResult>

  getTrackUrl: (track: TrackInfo) => Promise<TrackUrlResult>

  getTrackStream: (
    track: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: Record<string, JsonValue>
  ) => Promise<TrackStreamResult & { type?: string }>
}

function decodeHtml(text: string | null): string | null {
  if (!text) return text

  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function parseJsonp(body: string): JsonValue | null {
  const trimmed = body.trim()
  if (!trimmed) return null

  try {
    if (trimmed.startsWith('LetrasSug(') && trimmed.endsWith(')')) {
      return JSON.parse(trimmed.slice('LetrasSug('.length, -1)) as JsonValue
    }

    const start = trimmed.indexOf('(')
    const end = trimmed.lastIndexOf(')')
    if (start !== -1 && end > start) {
      return JSON.parse(trimmed.slice(start + 1, end)) as JsonValue
    }

    return JSON.parse(trimmed) as JsonValue
  } catch {
    return null
  }
}

function extractMeta(html: string, property: string): string | null {
  const re1 = new RegExp(
    `<meta[^>]+property=["']${property}["'][^>]+content=["']([^"']+)["'][^>]*>`,
    'i'
  )
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${property}["'][^>]*>`,
    'i'
  )
  const match = html.match(re1) || html.match(re2)
  return match?.[1] ? decodeHtml(match[1]) : null
}

function extractCanonicalUrl(html: string): string | null {
  const linkMatch = html.match(
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["'][^>]*>/i
  )
  if (linkMatch?.[1]) {
    return decodeHtml(linkMatch[1])
  }

  return extractMeta(html, 'og:url')
}

function extractOmqLyric(html: string): LetrasOmqLyric | null {
  const match = html.match(/_omq\.push\(\['ui\/lyric',\s*({[\s\S]*?})\s*,/i)
  if (!match?.[1]) return null

  try {
    return JSON.parse(match[1]) as LetrasOmqLyric
  } catch {
    return null
  }
}

function buildTrackUrl(dns: string, url: string): string {
  return `https://www.letras.mus.br/${dns}/${url}/`
}

export default class LetrasMusSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'letrasmus.track.resolve',
      name: 'Letras.mus Track URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.letras.mus.br/daft-punk/get-lucky/'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          author: { op: 'matches', value: 'Daft Punk' },
          sourceName: { op: 'equals', value: 'letrasmus' }
        }
      }
    },
    {
      id: 'letrasmus.search.lmsearch',
      name: 'Letras.mus Search query (lmsearch:)',
      input: {
        type: 'search',
        searchType: 'lmsearch',
        value: 'Daft Punk Get Lucky'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          sourceName: { op: 'equals', value: 'letrasmus' }
        }
      }
    },
    {
      id: 'letrasmus.recommendations.lmrec',
      name: 'Letras.mus Artist radio recommendations (lmrec:)',
      input: {
        type: 'search',
        searchType: 'lmrec',
        value: 'daft-punk'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 5 }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly patterns: RegExp[]

  public readonly priority: number

  public readonly searchTerms: string[]

  public readonly recommendationTerm: string[]

  public readonly maxSearchResults: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.priority = 40
    this.searchTerms = ['lmsearch']
    this.recommendationTerm = ['lmrec']
    this.patterns = [LETRAS_PATTERN]

    const options = nodelink.options as LetrasRuntimeOptions
    this.maxSearchResults =
      typeof options.search?.maxResults === 'number' &&
      Number.isInteger(options.search?.maxResults) &&
      options.search?.maxResults > 0
        ? options.search.maxResults
        : 10
    this.streamCapabilities = { isMirror: true }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded LetrasMus source.')
    return true
  }

  public isLinkMatch(link: string): boolean {
    return LETRAS_PATTERN.test(link)
  }

  public async search(
    query: string,
    sourceTerm?: string
  ): Promise<SourceResult> {
    try {
      if (sourceTerm === 'lmrec') {
        return await this.recommend(query)
      }

      const tracks = await this.searchSolr(query)
      return tracks.length > 0
        ? { loadType: 'search', data: tracks }
        : { loadType: 'empty', data: {} }
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message: error instanceof Error ? error.message : String(error),
          severity: 'fault'
        }
      }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    if (!LETRAS_PATTERN.test(url)) {
      return { loadType: 'empty', data: {} }
    }

    try {
      const { body, statusCode, error } = await http1makeRequest(url, {
        method: 'GET'
      })

      const html = this.getTextBody({ body })
      if (error || statusCode !== 200 || !html) {
        return await this.resolveViaSolr(url)
      }

      const omq = extractOmqLyric(html)
      const title = omq?.Name || extractMeta(html, 'og:title') || 'Unknown'
      const author = omq?.Artist || 'Unknown'
      const artworkUrl = extractMeta(html, 'og:image')
      const youtubeId = omq?.YoutubeID || null
      const canonical = extractCanonicalUrl(html) || url

      let length = 0
      let finalArtwork = artworkUrl || null

      if (youtubeId) {
        try {
          const youtubeUrl = `https://www.youtube.com/watch?v=${youtubeId}`
          const youtubeResult =
            await this.getSourceManager()?.resolve(youtubeUrl)
          const youtubeTrack = youtubeResult
            ? this.extractTrackFromResolveResult(youtubeResult)
            : null

          if (youtubeTrack) {
            if (Number.isFinite(youtubeTrack.info.length)) {
              length = youtubeTrack.info.length
            }

            if (!finalArtwork && youtubeTrack.info.artworkUrl) {
              finalArtwork = youtubeTrack.info.artworkUrl
            }
          }
        } catch {}
      }

      return {
        loadType: 'track',
        data: this.buildTrack({
          identifier: canonical,
          author,
          length,
          title,
          uri: canonical,
          artworkUrl: finalArtwork
        })
      }
    } catch (error) {
      const solrResult = await this.resolveViaSolr(url).catch(() => null)
      if (
        solrResult &&
        solrResult.loadType !== 'empty' &&
        solrResult.loadType !== 'error'
      ) {
        return solrResult
      }
      return {
        loadType: 'error',
        exception: {
          message: error instanceof Error ? error.message : String(error),
          severity: 'fault'
        }
      }
    }
  }

  private async resolveViaSolr(url: string): Promise<SourceResult> {
    const songMatch =
      /^https?:\/\/(?:www\.)?letras\.(?:mus\.br|com)\/([a-z0-9-]+)\/([a-z0-9-]+)\/?/i.exec(
        url
      )

    if (songMatch) {
      const artistSlug = songMatch[1]
      const songSlug = songMatch[2]
      if (artistSlug && songSlug) {
        const queryTerm = `${artistSlug.replace(/-/g, ' ')} ${songSlug.replace(/-/g, ' ')}`
        const tracks = await this.searchSolr(queryTerm)
        const matched =
          tracks.find((t) => {
            const matchUri = t.info.uri.toLowerCase()
            return (
              matchUri.includes(`/${artistSlug}/${songSlug}/`) ||
              matchUri.includes(`/${songSlug}/`)
            )
          }) || tracks[0]

        if (matched) {
          return {
            loadType: 'track',
            data: {
              ...matched,
              info: {
                ...matched.info,
                identifier: url,
                uri: url
              }
            }
          }
        }
      }
    }

    return { loadType: 'empty', data: {} }
  }

  public async getTrackUrl(
    decodedTrack: TrackInfo
  ): Promise<TrackUrlResult | SourceResult> {
    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      return {
        loadType: 'error',
        exception: {
          message: 'Source manager is not available for LetrasMus resolution.',
          severity: 'fault'
        }
      }
    }

    try {
      const youtubeId = decodedTrack.uri
        ? await this.resolveYoutubeIdFromPage(decodedTrack.uri)
        : null

      if (youtubeId) {
        const youtubeUrl = `https://www.youtube.com/watch?v=${youtubeId}`
        const youtubeResult = await sourceManager.resolve(youtubeUrl)
        const youtubeTrack = this.extractTrackFromResolveResult(youtubeResult)

        if (youtubeTrack) {
          const streamInfo = await sourceManager.getTrackUrl(youtubeTrack.info)
          return { newTrack: youtubeTrack, ...streamInfo }
        }
      }

      const query = `${decodedTrack.title} ${decodedTrack.author}`.trim()
      const searchResult = await sourceManager.searchWithDefault(query)

      if (
        searchResult.loadType !== 'search' ||
        searchResult.data.length === 0
      ) {
        return {
          loadType: 'error',
          exception: {
            message: 'No suitable alternative found.',
            severity: 'fault'
          }
        }
      }

      const searchTracks = searchResult.data as unknown as LetrasTrackData[]

      const bestMatchCandidate = getBestMatch(searchTracks, decodedTrack)
      const bestMatch = bestMatchCandidate
        ? this.findTrackDataByCandidate(searchTracks, bestMatchCandidate)
        : null

      if (!bestMatch) {
        return {
          loadType: 'error',
          exception: {
            message: 'No suitable alternative found after filtering.',
            severity: 'common'
          }
        }
      }

      const streamInfo = await sourceManager.getTrackUrl(bestMatch.info)
      return { newTrack: bestMatch, ...streamInfo }
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message: error instanceof Error ? error.message : String(error),
          severity: 'fault'
        }
      }
    }
  }

  public async loadStream(
    track: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: Record<string, JsonValue>
  ): Promise<TrackStreamResult & { type?: string }> {
    const sourceManager = this.getSourceManager()
    if (!sourceManager) {
      throw new Error('Source manager is not available for LetrasMus streaming')
    }

    return sourceManager.getTrackStream(track, url, protocol, additionalData)
  }

  public async searchSolr(query: string): Promise<LetrasTrackData[]> {
    const url = `${SOLR_ENDPOINT}?q=${encodeURIComponent(query)}&wt=json&callback=LetrasSug`
    const { body, statusCode, error } = await http1makeRequest(url, {
      method: 'GET'
    })

    const text = this.getTextBody({ body })
    if (error || statusCode !== 200 || !text) {
      throw new Error(`Letras search failed: ${error ?? statusCode}`)
    }

    const parsed = parseJsonp(text)
    const responseRecord =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? this.getRecordFromValue(parsed)
        : null
    const responseData = responseRecord
      ? this.getRecord(responseRecord, 'response')
      : null
    const docs = responseData ? this.getArray(responseData, 'docs') : []

    return docs
      .map((value) => this.toSolrDoc(value))
      .filter((doc): doc is LetrasSolrDoc => doc !== null)
      .filter((doc) => doc.t === '2' && !!doc.dns && !!doc.url)
      .slice(0, this.maxSearchResults)
      .map((doc) => {
        const uri = buildTrackUrl(doc.dns as string, doc.url as string)
        return this.buildTrack({
          identifier: uri,
          author: doc.art || 'Unknown',
          length: 0,
          title: doc.txt || 'Unknown',
          uri,
          artworkUrl: doc.imgm || doc.img || null
        })
      })
  }

  public async recommend(query: string): Promise<SourceResult> {
    let artistSlug = query.match(ARTIST_PATTERN)?.[1] || null

    if (!artistSlug) {
      try {
        const searchTracks = await this.searchSolr(query)
        const firstUri = searchTracks[0]?.info.uri
        artistSlug = firstUri?.match(ARTIST_PATTERN)?.[1] || null
      } catch {}
    }

    if (!artistSlug) {
      return { loadType: 'empty', data: {} }
    }

    const recUrl = `${RECOMMENDATION_ENDPOINT}/${artistSlug}/`
    const { body, statusCode, error } = await http1makeRequest(recUrl, {
      method: 'GET'
    })

    const payload =
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      !Buffer.isBuffer(body)
        ? (body as JsonRecord)
        : null

    if (error || statusCode !== 200 || !payload) {
      return {
        loadType: 'error',
        exception: {
          message: `Letras recommendation failed: ${error ?? statusCode}`,
          severity: 'fault'
        }
      }
    }

    const songList = this.getArray(payload, 'SongList')
    const tracks = songList
      .map((item) => this.toRecommendationItem(item))
      .filter((item): item is LetrasRecommendationItem => item !== null)
      .filter((item) => !!item.DNS && !!item.URL)
      .slice(0, this.maxSearchResults)
      .map((item) => {
        const uri = buildTrackUrl(item.DNS as string, item.URL as string)
        return this.buildTrack({
          identifier: uri,
          author: item.Artist || 'Unknown',
          length: 0,
          title: item.Name || 'Unknown',
          uri,
          artworkUrl: null
        })
      })

    if (tracks.length === 0) {
      return { loadType: 'empty', data: {} }
    }

    const playlistName =
      this.getString(payload, 'Name') || `${artistSlug} Radio`
    return {
      loadType: 'playlist',
      data: {
        info: {
          name: playlistName,
          selectedTrack: 0
        },
        pluginInfo: {
          type: 'recommendations'
        },
        tracks
      }
    }
  }

  private async resolveYoutubeIdFromPage(url: string): Promise<string | null> {
    try {
      const { body, statusCode, error } = await http1makeRequest(url, {
        method: 'GET'
      })

      const html = this.getTextBody({ body })
      if (error || statusCode !== 200 || !html) {
        return null
      }

      return extractOmqLyric(html)?.YoutubeID || null
    } catch {
      return null
    }
  }

  private buildTrack(input: {
    identifier: string

    author: string

    length: number

    title: string

    uri: string

    artworkUrl: string | null
  }): LetrasTrackData {
    const info: LetrasTrackInfo = {
      identifier: input.identifier,
      isSeekable: true,
      author: input.author,
      length: input.length,
      isStream: false,
      position: 0,
      title: input.title,
      uri: input.uri,
      artworkUrl: input.artworkUrl,
      isrc: null,
      sourceName: 'letrasmus',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  private extractTrackFromResolveResult(
    result: SourceResult
  ): LetrasTrackData | null {
    if (result.loadType === 'track') {
      const trackData = result.data as JsonValue | LetrasTrackData | undefined
      if (this.isTrackData(trackData)) {
        return trackData
      }
    }

    if (result.loadType === 'playlist') {
      const playlistData = result.data as unknown as
        | JsonValue
        | { tracks: LetrasTrackData[] }
        | undefined
      if (this.isPlaylistData(playlistData) && playlistData.tracks.length > 0) {
        return playlistData.tracks[0] ?? null
      }
    }

    return null
  }

  private getSourceManager(): LetrasSourceManager | null {
    const sourceManager = this.nodelink.sources as
      | LetrasSourceManager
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

  private getValue(record: JsonRecord, key: string): JsonValue | undefined {
    return record[key]
  }

  private toSolrDoc(value: JsonValue): LetrasSolrDoc | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    return {
      t: this.getString(record, 't'),
      dns: this.getString(record, 'dns'),
      url: this.getString(record, 'url'),
      art: this.getString(record, 'art'),
      txt: this.getString(record, 'txt'),
      img: this.getString(record, 'img'),
      imgm: this.getString(record, 'imgm')
    }
  }

  private toRecommendationItem(
    value: JsonValue
  ): LetrasRecommendationItem | null {
    const record = this.getRecordFromValue(value)
    if (!record) {
      return null
    }

    return {
      DNS: this.getString(record, 'DNS'),
      URL: this.getString(record, 'URL'),
      Artist: this.getString(record, 'Artist'),
      Name: this.getString(record, 'Name')
    }
  }

  private isTrackData(
    value: JsonValue | LetrasTrackData | undefined
  ): value is LetrasTrackData {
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

  private isPlaylistData(
    value: JsonValue | { tracks: LetrasTrackData[] } | undefined
  ): value is { tracks: LetrasTrackData[] } {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    const tracks = this.getValue(record, 'tracks')
    return (
      Array.isArray(tracks) &&
      tracks.every((track) => this.isTrackData(track as JsonValue))
    )
  }

  private isTrackDataArray(
    value: JsonValue | LetrasTrackData[] | undefined
  ): value is LetrasTrackData[] {
    return Array.isArray(value) && value.every((item) => this.isTrackData(item))
  }

  private findTrackDataByCandidate(
    tracks: LetrasTrackData[],
    candidate: BestMatchCandidate
  ): LetrasTrackData | null {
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
