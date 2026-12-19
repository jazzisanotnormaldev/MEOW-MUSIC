import { PassThrough, pipeline } from 'node:stream'
import type {
  BandcampApiSearchResponse,
  BandcampJsonLdData,
  BandcampTrackBuildInput,
  BandcampTralbumData,
  BandcampTralbumTrack
} from '../typings/sources/bandcamp.types.ts'
import type {
  PlaylistData,
  SourceResult,
  TrackData,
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

const BANDCAMP_BASE_URL = 'https://bandcamp.com'
const BANDCAMP_SEARCH_API_URL = `${BANDCAMP_BASE_URL}/api/bcsearch_public_api/1/autocomplete_elastic`
const BANDCAMP_TRACK_PATTERN =
  /^https?:\/\/([^/]+)\.bandcamp\.com\/(track|album)\/([^/?]+)/
const BANDCAMP_PLAYLIST_PATTERN =
  /^https?:\/\/(?:www\.)?bandcamp\.com\/([^/?#]+)\/playlist\/([^/?#]+)/
const BANDCAMP_PLAYER_API_PATH = '/api/player/2/player_data_web'
const PLAYLIST_ELEMENT_REGEX = /<[a-z][^>]*\sid="PlaylistPage"[^>]*>/i
const DATA_BLOB_REGEX = /\sdata-blob="([^"]*)"/
const CHALLENGE_PAGE_MARKER = '<title>Client Challenge</title>'

const REQUEST_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
}
const STREAM_URL_REGEX = /https?:\/\/t4\.bcbits\.com\/stream\/[^"'\s]+/
const TRALBUM_REGEX = /data-tralbum="([^"]*(?:"[^"]*)*?)"/
const JSON_LD_REGEX =
  /<script\s+type="application\/ld\+json"\s*>([\s\S]*?)<\/script>/

interface BandcampPlaylistTrack {
  id: number | string
  title?: string | null
  artistName?: string | null
  duration?: number
  url?: string
  artId?: number | string | null
  album?: { artId?: number | string | null } | null
  isStreamingDisabled?: boolean
}

interface BandcampPlaylistTracklist {
  itemType?: string
  itemId?: number | string
  itemUrl?: string
  title?: string | null
  imageId?: number | string | null
  isArt?: boolean
  attribution?: { name?: string | null } | null
  tracks: BandcampPlaylistTrack[]
  tracksSummary?: { totalCount?: number } | null
  nextCursor?: number | string | null
}

export default class BandcampSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'bandcamp.track.resolve',
      name: 'Bandcamp Track URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://carpenterbrut.bandcamp.com/track/maniac-feat-yann-ligner'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'MANIAC' },
          author: { op: 'matches', value: 'Carpenter Brut' },
          sourceName: { op: 'equals', value: 'bandcamp' }
        }
      }
    },
    {
      id: 'bandcamp.album.resolve',
      name: 'Bandcamp Album URL resolution',
      input: {
        type: 'resolve',
        value: 'https://carpenterbrut.bandcamp.com/album/trilogy'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 10 },
        metadata: {
          author: { op: 'matches', value: 'Carpenter Brut' }
        }
      }
    },
    {
      id: 'bandcamp.search.bcsearch',
      name: 'Bandcamp Search query (bcsearch:)',
      input: {
        type: 'search',
        value: 'carpenter brut maniac',
        searchType: 'bcsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly baseUrl = BANDCAMP_BASE_URL

  public readonly patterns: RegExp[] = [
    BANDCAMP_TRACK_PATTERN,
    BANDCAMP_PLAYLIST_PATTERN
  ]

  public readonly searchTerms = ['bcsearch']

  public readonly priority = 90

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp3'],
      codecs: ['mpeg']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded BandCamp source.')
    return true
  }

  public isLinkMatch(link: string): boolean {
    return this.patterns.some((pattern) => pattern.test(link))
  }

  public async search(query: string): Promise<SourceResult> {
    try {
      const request = await makeRequest(BANDCAMP_SEARCH_API_URL, {
        method: 'POST',
        disableBodyCompression: true,
        headers: REQUEST_HEADERS,
        body: {
          search_text: query,
          search_filter: 't',
          full_page: true,
          fan_id: null
        }
      })

      if (request.error || request.statusCode !== 200) {
        return {
          loadType: 'error',
          exception: {
            message:
              request.error ??
              `BandCamp search API returned status ${request.statusCode}.`,
            severity: 'fault',
            cause: 'Request Failed'
          }
        }
      }

      const response = this.getJsonBody<BandcampApiSearchResponse>(request.body)

      if (!response?.auto?.results || response.auto.results.length === 0) {
        logger(
          'debug',
          'Sources',
          `No results found on BandCamp for: "${query}"`
        )
        return { loadType: 'empty', data: {} }
      }

      const tracks: TrackData[] = []
      const maxResults = this.getMaxSearchResults()

      for (const item of response.auto.results) {
        if (tracks.length >= maxResults) break

        if (!item.name || !item.item_url_path) continue

        tracks.push(
          this.buildTrack({
            identifier: item.id != null ? String(item.id) : null,
            title: item.name,
            author: item.band_name || null,
            uri: item.item_url_path,
            artworkUrl: item.art_id
              ? this.createArtworkUrl(item.art_id)
              : (item.img ?? null)
          })
        )
      }

      if (tracks.length === 0) {
        logger(
          'warn',
          'Sources',
          'Search results found on BandCamp, but no tracks could be parsed.'
        )
        return { loadType: 'empty', data: {} }
      }

      logger(
        'debug',
        'Sources',
        `Found ${tracks.length} tracks on BandCamp for: "${query}"`
      )
      return { loadType: 'search', data: tracks }
    } catch (error) {
      return this.createSourceException(
        error instanceof Error ? error.message : 'BandCamp search failed.',
        'fault',
        'Exception'
      )
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    try {
      if (BANDCAMP_PLAYLIST_PATTERN.test(url)) {
        return await this.resolvePlaylist(url)
      }

      const pageData = await this.fetchPageData(url)
      if (!pageData) {
        logger('warn', 'Sources', `Failed to fetch BandCamp page for: ${url}`)
        return { loadType: 'empty', data: {} }
      }

      const { tralbum, jsonLd } = pageData

      if (!tralbum?.trackinfo || tralbum.trackinfo.length === 0) {
        logger(
          'warn',
          'Sources',
          `No 'tralbum' data found on BandCamp for: ${url}`
        )
        return { loadType: 'empty', data: {} }
      }

      const artworkUrl =
        this.createArtworkUrl(tralbum.art_id) ??
        (typeof jsonLd?.image === 'string' ? jsonLd.image : null)
      const author =
        this.normalizeText(tralbum.artist) ??
        this.normalizeText(jsonLd?.byArtist?.name) ??
        'Unknown Artist'
      const pageIsrc = tralbum.current?.isrc ?? jsonLd?.isrcCode ?? null

      if (tralbum.trackinfo.length > 1) {
        const tracks: TrackData[] = []

        for (const item of tralbum.trackinfo) {
          const trackUrl = item.title_link
            ? this.buildAbsoluteTrackUrl(item.title_link, url)
            : null

          if (!trackUrl) continue

          tracks.push(
            this.buildTrack({
              identifier: this.getTrackIdentifier(item, trackUrl),
              isSeekable: true,
              author,
              length: this.toDurationMilliseconds(item.duration),
              isStream: false,
              title: this.normalizeText(item.title),
              uri: trackUrl,
              artworkUrl
            })
          )
        }

        if (tracks.length === 0) {
          return { loadType: 'empty', data: {} }
        }

        const rawTralbum = tralbum as unknown as Record<string, unknown>
        const rawCurrent = (tralbum.current ?? {}) as Record<string, unknown>
        const isAlbum = rawCurrent.type === 'album' || rawTralbum.item_type === 'album'
        const playlist: PlaylistData = {
          info: {
            name:
              this.normalizeText(tralbum.current?.title) ?? 'BandCamp Playlist',
            selectedTrack: 0
          },
          pluginInfo: {
            type: isAlbum ? 'album' : 'playlist',
            identifier: String(rawTralbum.id ?? rawCurrent.id ?? ''),
            url: (rawTralbum.url as string | undefined) ?? url,
            artworkUrl: artworkUrl || null,
            author: author || this.normalizeText(tralbum.artist) || null,
            isAlbum,
            createdAt: (rawCurrent.release_date as string | undefined) || null,
            totalTracks: tracks.length
          },
          tracks
        }

        return { loadType: 'playlist', data: playlist }
      }

      const trackData = tralbum.trackinfo[0]
      if (!trackData) {
        return { loadType: 'empty', data: {} }
      }

      const track = this.buildTrack({
        identifier: this.getTrackIdentifier(trackData, url),
        isSeekable: true,
        author,
        length:
          this.toDurationMilliseconds(trackData.duration) ??
          this.parseIsoDuration(jsonLd?.duration),
        isStream: false,
        title: this.normalizeText(trackData.title),
        uri: url,
        artworkUrl,
        isrc: pageIsrc
      })

      return { loadType: 'track', data: track }
    } catch (error) {
      return this.createSourceException(
        error instanceof Error ? error.message : 'BandCamp resolve failed.',
        'fault',
        'Exception'
      )
    }
  }

  private async resolvePlaylist(url: string): Promise<SourceResult> {
    const pageData = await this.fetchPageData(url)
    if (!pageData) {
      logger('warn', 'Sources', `Failed to fetch BandCamp page for: ${url}`)
      return { loadType: 'empty', data: {} }
    }

    const firstPage = this.parsePlaylistBlob(pageData.rawPage)
    if (!firstPage) {
      logger(
        'warn',
        'Sources',
        `No playlist data found on BandCamp for: ${url}`
      )
      return { loadType: 'empty', data: {} }
    }

    const max = this.getMaxPlaylistLength()
    const items: BandcampPlaylistTrack[] = []
    const addPlayable = (page: BandcampPlaylistTrack[]): void => {
      for (const item of page) {
        if (item.url && !item.isStreamingDisabled) items.push(item)
      }
    }

    addPlayable(firstPage.tracks)

    let cursor =
      firstPage.itemType != null && firstPage.itemId != null
        ? firstPage.nextCursor
        : null

    while (cursor != null && items.length < max) {
      const nextPage = await this.fetchPlaylistPage(firstPage, cursor)
      if (!nextPage?.tracks?.length) break

      addPlayable(nextPage.tracks)

      if (nextPage.nextCursor === cursor) break
      cursor = nextPage.nextCursor
    }

    const tracks: TrackData[] = items.slice(0, max).map((item) =>
      this.buildTrack({
        identifier: String(item.id),
        isSeekable: true,
        author: this.normalizeText(item.artistName),
        length: this.toDurationMilliseconds(item.duration),
        isStream: false,
        title: this.normalizeText(item.title),
        uri: item.url as string,
        artworkUrl: this.createArtworkUrl(item.artId ?? item.album?.artId)
      })
    )

    if (tracks.length === 0) {
      return { loadType: 'empty', data: {} }
    }

    const playlist: PlaylistData = {
      info: {
        name: this.normalizeText(firstPage.title) ?? 'BandCamp Playlist',
        selectedTrack: 0
      },
      pluginInfo: {
        type: 'playlist',
        ...(firstPage.itemId != null
          ? { identifier: String(firstPage.itemId) }
          : {}),
        url: firstPage.itemUrl ?? url,
        artworkUrl: this.createPlaylistArtworkUrl(
          firstPage.imageId,
          firstPage.isArt
        ),
        author: this.normalizeText(firstPage.attribution?.name),
        totalTracks: firstPage.tracksSummary?.totalCount ?? tracks.length,
        isPartial:
          (firstPage.tracksSummary?.totalCount ?? tracks.length) >
          tracks.length
      },
      tracks
    }

    return { loadType: 'playlist', data: playlist }
  }

  public async getTrackUrl(
    track: TrackInfo
  ): Promise<
    | (TrackUrlResult & { url: string; protocol: 'https'; format: 'mp3' })
    | SourceResult
  > {
    if (
      !track.uri ||
      (!BANDCAMP_TRACK_PATTERN.test(track.uri) &&
        !BANDCAMP_PLAYLIST_PATTERN.test(track.uri))
    ) {
      return {
        loadType: 'error',
        exception: {
          message: 'Invalid Bandcamp track URI.',
          severity: 'common'
        }
      }
    }

    try {
      const { body, error, statusCode } = await makeRequest(track.uri, {
        method: 'GET',
        headers: REQUEST_HEADERS
      })

      if (error || statusCode !== 200) {
        return {
          loadType: 'error',
          exception: {
            message: `Failed to fetch track page: ${error ?? statusCode}`,
            severity: 'fault',
            cause: 'Request Failed'
          }
        }
      }

      const page = this.getResponseText({ body })
      if (page === null) {
        return {
          loadType: 'error',
          exception: {
            message: 'BandCamp returned an unreadable track page.',
            severity: 'fault',
            cause: 'Invalid Response'
          }
        }
      }

      const streamUrl = this.extractStreamUrlFromPage(page, track.identifier)

      if (!streamUrl) {
        return {
          loadType: 'error',
          exception: {
            message: 'No stream URL was found in the page content.',
            severity: 'fault',
            cause: 'Stream Extraction Failed'
          }
        }
      }

      return {
        url: streamUrl,
        protocol: 'https',
        format: 'mp3'
      }
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message:
            error instanceof Error
              ? error.message
              : 'BandCamp stream extraction failed.',
          severity: 'fault',
          cause: 'Stream Extraction Failed'
        }
      }
    }
  }

  public async loadStream(
    decodedTrack: TrackInfo,
    url: string
  ): Promise<TrackStreamResult | SourceResult> {
    logger(
      'debug',
      'Sources',
      `Loading BandCamp stream for "${decodedTrack.title}"`
    )

    try {
      const parsedUrl = new URL(url)
      const isAllowedHost =
        parsedUrl.hostname.endsWith('.bcbits.com') ||
        parsedUrl.hostname === 'bcbits.com' ||
        parsedUrl.hostname.endsWith('.bandcamp.com') ||
        parsedUrl.hostname === 'bandcamp.com'

      if (!isAllowedHost) {
        throw new Error('Invalid Bandcamp stream URL destination.')
      }

      const validReferer =
        decodedTrack.uri &&
        (BANDCAMP_TRACK_PATTERN.test(decodedTrack.uri) ||
          BANDCAMP_PLAYLIST_PATTERN.test(decodedTrack.uri))
          ? decodedTrack.uri
          : BANDCAMP_BASE_URL

      const response = await makeRequest(url, {
        method: 'GET',
        streamOnly: true,
        headers: {
          Referer: validReferer
        }
      })

      if (response.error || response.statusCode !== 200 || !response.stream) {
        return {
          loadType: 'error',
          exception: {
            message:
              response.error ??
              `BandCamp returned an invalid stream status: ${response.statusCode}`,
            severity: 'common',
            cause: 'Upstream'
          }
        }
      }

      const stream = new PassThrough()
      stream.once('close', () => {
        ;(response.stream as { destroy?: () => void }).destroy?.()
      })
      pipeline(
        response.stream,
        stream,
        (error: NodeJS.ErrnoException | null) => {
          if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
            logger(
              'error',
              'Sources',
              `BandCamp stream error: ${error.message}`
            )
          }
        }
      )

      return { stream }
    } catch (error) {
      logger(
        'error',
        'Sources',
        `Failed to load BandCamp stream: ${error instanceof Error ? error.message : 'unknown error'}`
      )
      return {
        loadType: 'error',
        exception: {
          message:
            error instanceof Error
              ? error.message
              : 'Failed to load BandCamp stream.',
          severity: 'common',
          cause: 'Upstream'
        }
      }
    }
  }

  public async fetchPageData(url: string): Promise<{
    tralbum: BandcampTralbumData | null
    jsonLd: BandcampJsonLdData | null
    rawPage: string
  } | null> {
    const { body, error, statusCode } = await makeRequest(url, {
      method: 'GET',
      headers: REQUEST_HEADERS
    })

    if (error || statusCode !== 200) {
      logger(
        'error',
        'Sources',
        `Failed to fetch BandCamp page: ${error ?? statusCode}`
      )
      return null
    }

    const page = this.getResponseText({ body })
    if (page === null) return null

    if (page.includes(CHALLENGE_PAGE_MARKER)) {
      throw new Error(`BandCamp served a bot challenge page for: ${url}`)
    }

    const tralbum = this.parseTralbumFromPage(page)
    const jsonLd = this.parseJsonLdFromPage(page)

    return { tralbum, jsonLd, rawPage: page }
  }

  public buildTrack(partialInfo: BandcampTrackBuildInput): TrackData {
    const track: TrackEncodeInput & TrackInfo = {
      identifier:
        partialInfo.identifier?.trim() ||
        this.getIdentifierFromUrl(partialInfo.uri),
      isSeekable: partialInfo.isSeekable ?? true,
      author: partialInfo.author?.trim() || 'Unknown Artist',
      length: partialInfo.length ?? -1,
      isStream: partialInfo.isStream ?? false,
      position: 0,
      title: partialInfo.title?.trim() || 'Unknown Title',
      uri: partialInfo.uri,
      artworkUrl: partialInfo.artworkUrl,
      isrc: partialInfo.isrc ?? null,
      sourceName: 'bandcamp',
      details: []
    }

    return {
      encoded: encodeTrack(track),
      info: track,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  public getIdentifierFromUrl(url: string): string {
    const match = url.match(BANDCAMP_TRACK_PATTERN)
    return match ? `${match[1]}:${match[3]}` : url
  }

  private parseTralbumFromPage(page: string): BandcampTralbumData | null {
    const match = page.match(TRALBUM_REGEX)
    if (!match?.[1]) return null

    try {
      const decoded = this.decodeHtmlEntities(match[1])
      return JSON.parse(decoded) as BandcampTralbumData
    } catch (error) {
      logger(
        'warn',
        'Sources',
        `Failed to parse BandCamp tralbum payload: ${error instanceof Error ? error.message : 'invalid JSON'}`
      )
      return null
    }
  }

  private parseJsonLdFromPage(page: string): BandcampJsonLdData | null {
    const match = page.match(JSON_LD_REGEX)
    if (!match?.[1]) return null

    try {
      return JSON.parse(match[1].trim()) as BandcampJsonLdData
    } catch {
      return null
    }
  }

  private parsePlaylistBlob(page: string): BandcampPlaylistTracklist | null {
    const element = page.match(PLAYLIST_ELEMENT_REGEX)?.[0]
    const raw = element?.match(DATA_BLOB_REGEX)?.[1]
    if (!raw) return null

    try {
      const blob = JSON.parse(this.decodeHtmlEntities(raw)) as {
        appData?: { tracklist?: BandcampPlaylistTracklist }
      }
      const tracklist = blob.appData?.tracklist

      return tracklist && Array.isArray(tracklist.tracks) ? tracklist : null
    } catch (error) {
      logger(
        'warn',
        'Sources',
        `Failed to parse BandCamp playlist payload: ${error instanceof Error ? error.message : 'invalid JSON'}`
      )
      return null
    }
  }

  private async fetchPlaylistPage(
    playlist: BandcampPlaylistTracklist,
    cursor: number | string
  ): Promise<BandcampPlaylistTracklist | null> {
    const request = await makeRequest(
      `${this.baseUrl}${BANDCAMP_PLAYER_API_PATH}`,
      {
        method: 'POST',
        disableBodyCompression: true,
        headers: REQUEST_HEADERS,
        body: {
          item_type: playlist.itemType,
          item_id: playlist.itemId,
          next_cursor: cursor
        }
      }
    )

    if (request.error || request.statusCode !== 200) {
      logger(
        'warn',
        'Sources',
        `BandCamp playlist page request failed: ${request.error ?? request.statusCode}`
      )
      return null
    }

    const response = this.getJsonBody<
      BandcampPlaylistTracklist & { tracklist?: BandcampPlaylistTracklist }
    >(request.body)

    return response?.tracklist ?? response
  }

  private extractStreamUrlFromPage(
    page: string,
    trackId?: string
  ): string | null {
    const tralbum = this.parseTralbumFromPage(page)
    if (tralbum?.trackinfo) {
      const trackData = trackId
        ? tralbum.trackinfo.find(
            (t) => String(t.track_id) === trackId || String(t.id) === trackId
          ) || tralbum.trackinfo[0]
        : tralbum.trackinfo[0]

      if (trackData?.file) {
        const mp3Url = trackData.file['mp3-128']
        if (mp3Url) {
          return this.decodeHtmlEntities(mp3Url)
        }
      }
    }

    const streamUrlMatch = this.decodeHtmlEntities(page).match(STREAM_URL_REGEX)
    return streamUrlMatch ? streamUrlMatch[0] : null
  }

  private getResponseText(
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

  private getJsonBody<T>(body: HttpRequestResult['body']): T | null {
    if (
      body !== null &&
      body !== undefined &&
      typeof body === 'object' &&
      !Buffer.isBuffer(body)
    ) {
      return body as T
    }

    const text = this.getResponseText({ body })
    if (text === null) return null

    try {
      return JSON.parse(text) as T
    } catch {
      return null
    }
  }

  private decodeHtmlEntities(value: string): string {
    return value
      .replaceAll('&quot;', '"')
      .replaceAll('&#34;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&#x27;', "'")
      .replaceAll('&apos;', "'")
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
      )
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
  }

  private normalizeText(value?: string | null): string | null {
    if (!value) return null

    const normalized = this.decodeHtmlEntities(value)
      .replace(/\s+/g, ' ')
      .trim()
    return normalized ? normalized : null
  }

  private toDurationMilliseconds(durationSeconds?: number): number {
    return durationSeconds ? Math.round(durationSeconds * 1000) : -1
  }

  private parseIsoDuration(iso?: string | null): number {
    if (!iso) return -1

    const match = iso.match(
      /P(?:(\d+)D)?(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/
    )
    if (!match) return -1

    const days = parseInt(match[1] || '0', 10)
    const hours = parseInt(match[2] || '0', 10)
    const minutes = parseInt(match[3] || '0', 10)
    const seconds = parseFloat(match[4] || '0')

    return Math.round(
      (days * 86400 + hours * 3600 + minutes * 60 + seconds) * 1000
    )
  }

  private createArtworkUrl(artId?: string | number | null): string | null {
    if (artId === undefined || artId === null || artId === '') {
      return null
    }

    return `https://f4.bcbits.com/img/a${String(artId)}_10.jpg`
  }

  private createPlaylistArtworkUrl(
    imageId?: string | number | null,
    isArt?: boolean
  ): string | null {
    if (imageId === undefined || imageId === null || imageId === '') {
      return null
    }

    if (isArt) return this.createArtworkUrl(imageId)

    return `https://f4.bcbits.com/img/${String(imageId)}_4x3t_500.webp`
  }

  private buildAbsoluteTrackUrl(
    titleLink: string,
    parentUrl: string
  ): string | null {
    try {
      return new URL(titleLink, parentUrl).href
    } catch {
      return null
    }
  }

  private getTrackIdentifier(
    track: BandcampTralbumTrack,
    fallbackUrl: string
  ): string {
    const identifier = track.track_id ?? track.id
    return identifier !== undefined && identifier !== null && identifier !== ''
      ? String(identifier)
      : this.getIdentifierFromUrl(fallbackUrl)
  }

  private getMaxSearchResults(): number {
    const options = this.nodelink.options
    const limit = options.search.maxResults

    return typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? limit
      : 10
  }

  private getMaxPlaylistLength(): number {
    const limit = this.nodelink.options.playback?.maxPlaylistLength

    return typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? limit
      : 100
  }

  private createSourceException(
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
