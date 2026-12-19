import { PassThrough } from 'node:stream'
import { desEcbDecryptBase64ToUtf8 } from '../decrypters/des-ecb.ts'
import type {
  JioSaavnApiParams,
  JioSaavnDecodedTrack,
  JioSaavnLoadStreamResult,
  JioSaavnNodeLinkContext,
  JioSaavnPlaylistData,
  JioSaavnResolveGroups,
  JioSaavnSearchResponse,
  JioSaavnSongDetailsResponse,
  JioSaavnSongPayload,
  JioSaavnSourceOptions,
  JioSaavnSourceResult,
  JioSaavnStationCreateResponse,
  JioSaavnStationSongResponse,
  JioSaavnTrackData,
  JioSaavnTrackUrlResult,
  JioSaavnUrlType,
  JioSaavnWebApiGetResponse
} from '../typings/sources/jiosaavn.types.ts'
import type { TrackInfo } from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  BestMatchCandidate,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import {
  encodeTrack,
  getBestMatch,
  http1makeRequest,
  logger
} from '../utils.ts'

const API_BASE = 'https://www.jiosaavn.com/api.php'
const J_BUFFER = Buffer.from('38346591')
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36',
  Accept: 'application/json'
}
const HTML_ENTITY_REGEX = /&(?:quot|amp);/g
const ENTITY_MAP = { '&quot;': '"', '&amp;': '&' }
const IDENTIFIER_REGEX = /^[A-Za-z0-9_,-]+$/
const DEFAULT_PLAYLIST_LIMIT = 50
const DEFAULT_ARTIST_LIMIT = 20

export default class JioSaavnSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'jiosaavn.track.resolve',
      name: 'JioSaavn Track URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://www.jiosaavn.com/song/kesariya-tu-fuljhadiyo-wale-tyohaaro-jesi-happy-diwali/AgIAQyBeWlI'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Kesariya' },
          author: { op: 'matches', value: 'Pritam' },
          sourceName: { op: 'equals', value: 'jiosaavn' }
        }
      }
    },
    {
      id: 'jiosaavn.album.resolve',
      name: 'JioSaavn Album URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.jiosaavn.com/album/brahmastra/xq4v9ZFC9iA_'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 5 },
        metadata: {
          sourceName: { op: 'equals', value: 'jiosaavn' }
        }
      }
    },
    {
      id: 'jiosaavn.search.jssearch',
      name: 'JioSaavn Search query (jssearch:)',
      input: {
        type: 'search',
        value: 'Kesariya',
        searchType: 'jssearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Kesariya' }
        }
      }
    }
  ]

  public readonly nodelink: JioSaavnNodeLinkContext

  public readonly config: JioSaavnSourceOptions

  public readonly searchTerms: string[]

  public readonly recommendationTerm: string[]

  public readonly patterns: RegExp[]

  public readonly priority: number

  public readonly playlistLoadLimit: number

  public readonly artistLoadLimit: number

  public constructor(nodelink: JioSaavnNodeLinkContext) {
    this.nodelink = nodelink
    this.config = nodelink.options.sources?.jiosaavn || {}
    this.searchTerms = ['jssearch']
    this.recommendationTerm = ['jsrec']
    this.patterns = [
      /^https?:\/\/(?:www\.)?jiosaavn\.com\/(?:(?<type>album|featured|song|s\/playlist|artist)\/)(?:[^/]+\/)(?<id>[A-Za-z0-9_,-]+)/
    ]
    this.priority = 60
    this.playlistLoadLimit =
      this.config.playlistLoadLimit || DEFAULT_PLAYLIST_LIMIT
    this.artistLoadLimit = this.config.artistLoadLimit || DEFAULT_ARTIST_LIMIT
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp4'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    if (this.config.enabled === false) return false
    logger('info', 'JioSaavn', 'JioSaavn source initialized.')
    return true
  }

  public async search(
    query: string,
    sourceTerm?: string
  ): Promise<JioSaavnSourceResult> {
    if (sourceTerm && this.recommendationTerm.includes(sourceTerm)) {
      return this.getRecommendations(query)
    }

    try {
      logger('debug', 'JioSaavn', `Searching for: ${query}`)

      const data = await this._getJson({
        __call: 'search.getResults',
        q: query,
        includeMetaTags: '1'
      })

      const payload = this.toObject(data) as JioSaavnSearchResponse | null
      if (!Array.isArray(payload?.results) || payload.results.length === 0) {
        logger('debug', 'JioSaavn', 'Search returned no results.')
        return this.emptyResult()
      }

      const tracks = payload.results
        .map((item) => this._parseTrack(item))
        .filter((item): item is JioSaavnTrackData => item !== null)

      return tracks.length > 0
        ? { loadType: 'search', data: tracks }
        : this.emptyResult()
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'JioSaavn', `Search error: ${message}`)
      return this.exceptionResult(message)
    }
  }

  public async getRecommendations(
    query: string
  ): Promise<JioSaavnSourceResult> {
    let id = query
    if (!IDENTIFIER_REGEX.test(query)) {
      const searchRes = await this.search(query, 'jssearch')
      if (
        searchRes.loadType === 'search' &&
        searchRes.data[0]?.info.identifier
      ) {
        id = searchRes.data[0].info.identifier
      } else {
        return this.emptyResult()
      }
    }

    try {
      const encodedId = encodeURIComponent(`["${id}"]`)
      let json = await this._getJson({
        __call: 'webradio.createEntityStation',
        api_version: '4',
        ctx: 'android',
        entity_id: encodedId,
        entity_type: 'queue'
      })

      const station = this.toObject(
        json
      ) as JioSaavnStationCreateResponse | null
      if (station?.stationid) {
        json = await this._getJson({
          __call: 'webradio.getSong',
          api_version: '4',
          ctx: 'android',
          stationid: encodeURIComponent(station.stationid),
          k: '20'
        })

        const playlist = this.getStationPlaylist(json)
        if (playlist) return playlist
      }

      const metadata = await this._fetchSongMetadata(id)
      if (metadata?.primary_artists_id) {
        json = await this._getJson({
          __call: 'search.artistOtherTopSongs',
          api_version: '4',
          ctx: 'wap6dot0',
          artist_ids: encodeURIComponent(metadata.primary_artists_id),
          song_id: encodeURIComponent(id),
          language: 'unknown'
        })

        if (Array.isArray(json) && json.length > 0) {
          const tracks = json
            .map((item) => this._parseTrack(item))
            .filter((item): item is JioSaavnTrackData => item !== null)

          if (tracks.length > 0) {
            return {
              loadType: 'playlist',
              data: {
                info: { name: 'JioSaavn Recommendations', selectedTrack: 0 },
                pluginInfo: { type: 'recommendations' },
                tracks
              }
            }
          }
        }
      }

      return this.emptyResult()
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'JioSaavn', `Recommendations error: ${message}`)
      return this.exceptionResult(message)
    }
  }

  public async resolve(url: string): Promise<JioSaavnSourceResult> {
    const pattern = this.patterns[0]
    if (!pattern) return this.emptyResult()
    const match = url.match(pattern)
    if (!match) return this.emptyResult()

    const groups = (match.groups || {}) as JioSaavnResolveGroups
    const type = groups.type
    const id = groups.id
    if (!type || !id) return this.emptyResult()

    logger('debug', 'JioSaavn', `Resolving ${type} with ID: ${id}`)

    try {
      if (type === 'song') {
        const trackData = await this._fetchSongMetadata(id)
        if (!trackData) {
          logger(
            'error',
            'JioSaavn',
            `All resolution methods failed for song ${id}`
          )
          return this.emptyResult()
        }

        const parsedTrack = this._parseTrack(trackData)
        return parsedTrack
          ? { loadType: 'track', data: parsedTrack }
          : this.emptyResult()
      }

      return this._resolveList(type, id)
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'JioSaavn', `Resolve error: ${message}`)
      return this.exceptionResult(message)
    }
  }

  public async getTrackUrl(
    decodedTrack: JioSaavnDecodedTrack
  ): Promise<JioSaavnTrackUrlResult> {
    try {
      logger(
        'debug',
        'JioSaavn',
        `Fetching stream for: ${decodedTrack.identifier}`
      )

      const trackData = await this._fetchSongMetadata(decodedTrack.identifier)
      if (!trackData) {
        return this.exceptionTrackUrlResult(
          'Track metadata not found',
          'common'
        )
      }

      if (!trackData.encrypted_media_url) {
        return this.exceptionTrackUrlResult('No encrypted_media_url found')
      }

      let playbackUrl = this._decryptUrl(trackData.encrypted_media_url)
      if (trackData['320kbps'] === 'true' || trackData['320kbps'] === true) {
        playbackUrl = playbackUrl.replace('_96.mp4', '_320.mp4')
      }

      return {
        url: playbackUrl,
        protocol: 'https',
        format: 'mp4',
        additionalData: {}
      }
    } catch (error) {
      logger(
        'warn',
        'JioSaavn',
        `Direct stream failed for ${decodedTrack.title}: ${this.getErrorMessage(error)}. Falling back to default search.`
      )
    }

    const searchResult = await this.nodelink.sources.searchWithDefault(
      `${decodedTrack.title} ${decodedTrack.author}`
    )

    if (
      searchResult.loadType !== 'search' ||
      !Array.isArray(searchResult.data)
    ) {
      return this.exceptionTrackUrlResult('No suitable alternative found.')
    }

    const candidates: BestMatchCandidate[] = []
    const fallbackTracks: TrackInfo[] = []
    for (const item of searchResult.data) {
      const obj = this.toObject(item)
      const info = obj?.info
      if (this.isTrackInfo(info)) {
        candidates.push({ info })
        fallbackTracks.push(info)
      }
    }

    const bestMatch = getBestMatch(candidates, decodedTrack)
    if (!bestMatch) {
      return this.exceptionTrackUrlResult('No suitable alternative found.')
    }

    const fallbackTrack = fallbackTracks.find(
      (track) =>
        track.title === bestMatch.info.title &&
        track.author === bestMatch.info.author &&
        track.length === bestMatch.info.length
    )

    if (!fallbackTrack) {
      return this.exceptionTrackUrlResult('No suitable alternative found.')
    }

    const streamInfo = await this.nodelink.sources.getTrackUrl(fallbackTrack)
    return { newTrack: { info: fallbackTrack }, ...streamInfo }
  }

  public async loadStream(
    _track: TrackInfo,
    url: string
  ): Promise<JioSaavnLoadStreamResult> {
    const { stream, error, statusCode } = await http1makeRequest(url, {
      method: 'GET',
      streamOnly: true,
      proxy: this.config.network?.proxy
    })

    if (error || statusCode !== 200 || !stream) {
      return this.exceptionLoadResult(
        `Failed to load stream: ${error || statusCode || 'unknown'}`
      )
    }

    const passthrough = new PassThrough()

    stream.on('data', (chunk) => {
      if (!passthrough.write(chunk)) stream.pause()
    })

    passthrough.on('drain', () => {
      stream.resume()
    })

    stream.on('end', () => {
      if (!passthrough.writableEnded) {
        passthrough.emit('finishBuffering')
        passthrough.end()
      }
    })

    stream.on('error', (err) => {
      logger('error', 'JioSaavn', `Stream error: ${this.getErrorMessage(err)}`)
      if (!passthrough.destroyed) {
        passthrough.destroy(err instanceof Error ? err : new Error(String(err)))
      }
    })

    return { stream: passthrough, type: 'mp4' }
  }

  private async _getJson(params: JioSaavnApiParams): Promise<unknown> {
    const url = new URL(API_BASE)
    url.search = new URLSearchParams({
      _format: 'json',
      _marker: '0',
      cc: 'in',
      ...Object.fromEntries(
        Object.entries(params).map(([key, value]) => [key, String(value)])
      )
    }).toString()

    const { body, error, statusCode } = await http1makeRequest(url.toString(), {
      method: 'GET',
      headers: HEADERS,
      proxy: this.config.network?.proxy
    })

    if (error || statusCode !== 200) {
      throw new Error(`JioSaavn API request failed: ${statusCode || 'unknown'}`)
    }

    if (typeof body === 'string') {
      if (!body.trim()) return null
      try {
        return JSON.parse(body)
      } catch {
        return null
      }
    }

    return body
  }

  private async _fetchSongMetadata(
    id: string
  ): Promise<JioSaavnSongPayload | null> {
    let data = await this._getJson({ __call: 'song.getDetails', pids: id })
    const details = this.toObject(data) as JioSaavnSongDetailsResponse | null

    if (details) {
      const byId = this._parseSongPayload(details[id])
      if (byId) return byId

      const firstSong = Array.isArray(details.songs)
        ? this._parseSongPayload(details.songs[0])
        : null
      if (firstSong) return firstSong
    }

    logger(
      'warn',
      'JioSaavn',
      `song.getDetails failed for ${id}. Retrying with webapi.get...`
    )

    data = await this._getJson({
      __call: 'webapi.get',
      api_version: '4',
      token: id,
      type: 'song'
    })

    const webApiPayload = this.toObject(
      data
    ) as JioSaavnWebApiGetResponse | null

    if (webApiPayload) {
      if (Array.isArray(webApiPayload.songs) && webApiPayload.songs[0]) {
        return this._parseSongPayload(webApiPayload.songs[0])
      }
      const values = Object.values(webApiPayload)
      if (values[0] && typeof values[0] === 'object') {
        const payload = this._parseSongPayload(values[0])
        if (payload) return payload
      }
    }

    return null
  }

  private async _resolveList(
    type: Exclude<JioSaavnUrlType, 'song'>,
    id: string
  ): Promise<JioSaavnSourceResult> {
    const params: JioSaavnApiParams = {
      __call: 'webapi.get',
      api_version: '4',
      token: id,
      type: type === 'featured' || type === 's/playlist' ? 'playlist' : type
    }

    if (type === 'artist') params.n_song = this.artistLoadLimit
    else params.n = this.playlistLoadLimit

    const data = await this._getJson(params)
    const payload = this.toObject(data) as JioSaavnWebApiGetResponse | null
    const list = Array.isArray(payload?.list)
      ? payload.list
      : Array.isArray(payload?.topSongs)
        ? payload.topSongs
        : []

    if (list.length === 0) return this.emptyResult()

    const tracks = list
      .map((item) => this._parseTrack(item))
      .filter((item): item is JioSaavnTrackData => item !== null)

    if (tracks.length === 0) return this.emptyResult()

    let name =
      typeof payload?.title === 'string' ? payload.title : payload?.name || ''
    if (type === 'artist') name = `${name}'s Top Tracks`

    const rawPayload = payload as Record<string, unknown> | null
    const rawCount =
      rawPayload?.list_count ??
      rawPayload?.song_count ??
      rawPayload?.count ??
      rawPayload?.total ??
      (rawPayload?.more_info as Record<string, unknown> | undefined)?.song_count
    const upstreamTotal =
      typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.floor(rawCount)
        : typeof rawCount === 'string' && /^\d+$/.test(rawCount.trim())
          ? parseInt(rawCount.trim(), 10)
          : null

    const limit =
      type === 'artist' ? this.artistLoadLimit : this.playlistLoadLimit
    let isPartial: boolean | undefined = undefined
    let totalTracks: number | null = null

    if (upstreamTotal !== null) {
      totalTracks = upstreamTotal
      isPartial = tracks.length < upstreamTotal
    } else if (tracks.length < limit) {
      totalTracks = tracks.length
      isPartial = false
    } else {
      totalTracks = null
    }

    const playlistData: JioSaavnPlaylistData = {
      info: {
        name: this._cleanString(name),
        selectedTrack: 0
      },
      pluginInfo: {
        type,
        totalTracks,
        ...(typeof isPartial === 'boolean' ? { isPartial } : {})
      },
      tracks
    }

    return { loadType: 'playlist', data: playlistData }
  }

  private _decryptUrl(encryptedUrl: string): string {
    return desEcbDecryptBase64ToUtf8(encryptedUrl, J_BUFFER)
  }

  private _cleanString(value: string): string {
    if (!value) return ''
    return value.replace(
      HTML_ENTITY_REGEX,
      (tag) => ENTITY_MAP[tag as keyof typeof ENTITY_MAP] || tag
    )
  }

  private _parseTrack(value: unknown): JioSaavnTrackData | null {
    const json = this._parseSongPayload(value)
    if (!json) return null

    const id = json.id
    if (typeof id !== 'string' && typeof id !== 'number') return null

    const title = this._cleanString(json.title || json.song || 'Unknown')
    const uri = typeof json.perma_url === 'string' ? json.perma_url : ''

    const durationMs =
      Number.parseInt(
        String(json.more_info?.duration || json.duration || '0'),
        10
      ) * 1000

    const primaryArtists = json.more_info?.artistMap?.primary_artists
    const artistList = json.more_info?.artistMap?.artists
    const metaArtist =
      Array.isArray(primaryArtists) && primaryArtists.length > 0
        ? primaryArtists
        : Array.isArray(artistList) && artistList.length > 0
          ? artistList
          : null

    const author = metaArtist
      ? this._cleanString(
          metaArtist
            .map((artist) =>
              typeof artist?.name === 'string' ? artist.name : null
            )
            .filter((name): name is string => Boolean(name))
            .join(', ')
        )
      : this._cleanString(
          json.more_info?.music ||
            json.primary_artists ||
            json.singers ||
            'Unknown Artist'
        )

    const artworkUrl =
      typeof json.image === 'string' && json.image.length > 0
        ? json.image.replace('150x150', '500x500')
        : null

    const info: TrackInfo = {
      identifier: String(id),
      isSeekable: true,
      author,
      length: Number.isFinite(durationMs) ? durationMs : 0,
      isStream: false,
      position: 0,
      title,
      uri,
      artworkUrl,
      isrc: null,
      sourceName: 'jiosaavn'
    }

    const encodedInput: TrackEncodeInput = { ...info, details: [] }

    return {
      encoded: encodeTrack(encodedInput),
      info,
      pluginInfo: {} as Record<string, unknown> as Record<string, unknown>
    }
  }

  private getStationPlaylist(value: unknown): JioSaavnSourceResult | null {
    const json = this.toObject(value) as JioSaavnStationSongResponse | null
    if (!json || json.error) return null

    const tracks = Object.values(json)
      .map((item) => this.toObject(item))
      .map((item) => this.toObject(item?.song))
      .map((song) => this._parseTrack(song))
      .filter((item): item is JioSaavnTrackData => item !== null)

    if (tracks.length === 0) return null

    return {
      loadType: 'playlist',
      data: {
        info: { name: 'JioSaavn Recommendations', selectedTrack: 0 },
        pluginInfo: { type: 'recommendations' },
        tracks
      }
    }
  }

  private _parseSongPayload(value: unknown): JioSaavnSongPayload | null {
    const json = this.toObject(value)
    if (!json) return null

    const id = json.id
    if (typeof id !== 'string' && typeof id !== 'number') return null

    return json as JioSaavnSongPayload
  }

  private isTrackInfo(value: unknown): value is TrackInfo {
    const info = this.toObject(value)
    return (
      info !== null &&
      typeof info.identifier === 'string' &&
      typeof info.title === 'string' &&
      typeof info.author === 'string' &&
      typeof info.length === 'number' &&
      typeof info.uri === 'string' &&
      typeof info.sourceName === 'string'
    )
  }

  private toObject(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  }

  private emptyResult(): JioSaavnSourceResult {
    return { loadType: 'empty', data: {} }
  }

  private exceptionResult(
    message: string,
    severity = 'fault'
  ): JioSaavnSourceResult {
    return { loadType: 'error', exception: { message, severity } }
  }

  private exceptionTrackUrlResult(
    message: string,
    severity = 'fault'
  ): JioSaavnTrackUrlResult {
    return { exception: { message, severity } }
  }

  private exceptionLoadResult(
    message: string,
    severity = 'fault'
  ): JioSaavnLoadStreamResult {
    return { exception: { message, severity } }
  }

  private isSearchResult(
    result: JioSaavnSourceResult
  ): result is { loadType: 'search'; data: JioSaavnTrackData[] } {
    return (
      'loadType' in result &&
      result.loadType === 'search' &&
      'data' in result &&
      Array.isArray(result.data)
    )
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }
}
