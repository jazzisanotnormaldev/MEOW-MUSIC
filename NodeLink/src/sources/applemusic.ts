import type { AppleMusicSourceConfig } from '../typings/config/config.types.ts'
import type {
  SourceInstance,
  SourceResult,
  TrackData,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import { encodeTrack, getBestMatch, http1makeRequest } from '../utils.ts'

interface AppleMusicAttributes {
  name?: string
  artistName?: string
  curatorName?: string
  url?: string
  artwork?: {
    url: string
    width: number
    height: number
  }
  durationInMillis?: number
  contentRating?: string
  isrc?: string
  albumName?: string
  trackCount?: number
  previews?: Array<{
    url: string
  }>
  editorialVideo?: {
    motionDetailSquare?: { video: string }
    motionDetailTall?: { video: string }
    motionSquareVideo1x1?: { video: string }
    motionArtistFullscreen16x9?: { video: string }
    motionArtistSquare1x1?: { video: string }
    motionArtistSquare?: { video: string }
    motionArtistFullscreen?: { video: string }
  }
}

interface AppleMusicResource {
  id: string
  type: string
  attributes?: AppleMusicAttributes
  relationships?: {
    tracks?: {
      data?: AppleMusicResource[]
      meta?: { total?: number }
    }
    albums?: {
      data?: AppleMusicResource[]
    }
  }
}

export default class AppleMusicSource implements SourceInstance {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'applemusic.track.resolve',
      name: 'Apple Music Track URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://music.apple.com/us/album/get-lucky/617154241?i=617154366'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          author: { op: 'matches', value: 'Daft Punk' },
          sourceName: { op: 'equals', value: 'applemusic' }
        }
      }
    },
    {
      id: 'applemusic.album.resolve',
      name: 'Apple Music Album URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://music.apple.com/us/album/random-access-memories/617154241'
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
      id: 'applemusic.playlist.resolve',
      name: 'Apple Music Playlist URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 20 }
      }
    },
    {
      id: 'applemusic.search.amsearch',
      name: 'Apple Music Search query (amsearch:)',
      input: {
        type: 'search',
        value: 'Daft Punk Get Lucky',
        searchType: 'amsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 },
        metadata: {
          title: { op: 'matches', value: 'Get Lucky' },
          sourceName: { op: 'equals', value: 'applemusic' }
        }
      }
    }
  ]

  private readonly nodelink: WorkerNodeLink

  private readonly config: AppleMusicSourceConfig

  public readonly searchTerms = ['amsearch']

  public readonly patterns = [
    /^https?:\/\/(?:www\.)?music\.apple\.com\/([a-z]{2})?\/?(album|playlist|artist|song)\/[^/]+\/([a-zA-Z0-9\-.]+)(?:\?i=(\d+))?/
  ]

  public readonly priority = 95

  private mediaApiToken: string | null = null

  private tokenExpiry: number | null = null

  private country = 'US'

  private playlistPageLimit = 0

  private albumPageLimit = 0

  private allowExplicit = true

  private tokenInitialized = false

  private setupPromise?: Promise<boolean>
  private rejectedToken?: string

  constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = (nodelink.options.sources?.applemusic || {
      enabled: false,
      playlistLoadLimit: 0,
      albumLoadLimit: 0,
      allowExplicit: true
    }) as AppleMusicSourceConfig
    this.streamCapabilities = { isMirror: true }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    this.setupPromise ??= this.initializeToken().finally(() => {
      this.setupPromise = undefined
    })
    return this.setupPromise
  }

  private async initializeToken(): Promise<boolean> {
    this.country = this.config.market || 'US'
    this.playlistPageLimit = this.config.playlistLoadLimit ?? 0
    this.albumPageLimit = this.config.albumLoadLimit ?? 0
    this.allowExplicit = this.config.allowExplicit ?? true

    if (this.tokenInitialized && this.isTokenValid()) return true

    const cachedToken = this.nodelink.credentialManager?.get<string>(
      'apple_media_api_token'
    )
    if (cachedToken && cachedToken !== this.rejectedToken) {
      this.mediaApiToken = cachedToken
      this.parseToken(cachedToken)
      if (this.isTokenValid()) {
        this.tokenInitialized = true
        return true
      }
    }

    if (
      this.config.mediaApiToken &&
      this.config.mediaApiToken !== 'token_here' &&
      this.config.mediaApiToken !== this.rejectedToken
    ) {
      this.mediaApiToken = this.config.mediaApiToken
      this.parseToken(this.mediaApiToken)
      if (this.isTokenValid()) {
        this.nodelink.credentialManager?.set(
          'apple_media_api_token',
          this.mediaApiToken,
          (this.tokenExpiry || 0) - Date.now()
        )
        this.tokenInitialized = true
        return true
      }
    }

    const newToken = await this.fetchNewToken()
    if (newToken) {
      this.mediaApiToken = newToken
      this.parseToken(newToken)
      this.nodelink.credentialManager?.set(
        'apple_media_api_token',
        newToken,
        (this.tokenExpiry || 0) - Date.now()
      )
      this.tokenInitialized = true
      return true
    }

    return false
  }

  private async fetchNewToken(): Promise<string | null> {
    try {
      const { body: html, statusCode } = await http1makeRequest(
        'https://music.apple.com/us/browse'
      )
      if (statusCode !== 200 || typeof html !== 'string') return null

      const scriptMatch = html.match(
        /<script\s+type="module"\s+crossorigin\s+src="([^"]+)"/
      )
      if (!scriptMatch?.[1]) return null

      const { body: jsData, statusCode: jsStatus } = await http1makeRequest(
        `https://music.apple.com${scriptMatch[1]}`
      )
      if (jsStatus !== 200 || typeof jsData !== 'string') return null

      const tokenMatch = jsData.match(
        /(?<token>(ey[\w-]+)\.([\w-]+)\.([\w-]+))/
      )
      const token = tokenMatch?.groups?.token
      return token ? Buffer.from(token).toString('utf8') : null
    } catch {
      return null
    }
  }

  private isTokenValid(): boolean {
    return (
      !!this.mediaApiToken &&
      (!this.tokenExpiry || Date.now() < this.tokenExpiry - 10000)
    )
  }

  private parseToken(token: string): void {
    try {
      const payload = token.split('.')[1]
      if (!payload) {
        this.tokenExpiry = null
        return
      }
      const decoded = JSON.parse(Buffer.from(payload, 'base64').toString())
      this.tokenExpiry = decoded.exp ? decoded.exp * 1000 : null
    } catch {
      this.tokenExpiry = null
    }
  }

  private async apiRequest<T>(
    path: string,
    retried = false
  ): Promise<T | null> {
    if (!this.tokenInitialized || !this.isTokenValid()) {
      const ok = await this.setup()
      if (!ok) throw new Error('Apple Music token unavailable')
    }

    const url = path.startsWith('http')
      ? path
      : `https://amp-api.music.apple.com/v1${path}`
    const token = this.mediaApiToken
    const { body, statusCode } = await http1makeRequest(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        Origin: 'https://music.apple.com'
      }
    })

    if (statusCode === 401 && !retried) {
      if (token && this.mediaApiToken === token) {
        this.rejectedToken = token
        this.tokenInitialized = false
      }
      return this.apiRequest<T>(path, true)
    }

    return typeof statusCode === 'number' &&
      statusCode >= 200 &&
      statusCode < 300
      ? (body as T)
      : null
  }

  public async search(
    query: string,
    _sourceName?: string,
    searchType = 'track'
  ): Promise<SourceResult> {
    try {
      const limit = (this.nodelink.options.search.maxResults as number) || 10
      const typeMap: Record<string, string> = {
        track: 'songs',
        album: 'albums',
        playlist: 'playlists',
        artist: 'artists'
      }
      const apiType = typeMap[searchType] || 'songs'

      const data = await this.apiRequest<{
        results: Record<string, { data: AppleMusicResource[] }>
      }>(
        `/catalog/${this.country}/search?term=${encodeURIComponent(query)}&limit=${limit}&types=${apiType}&extend=artistUrl,editorialVideo`
      )

      const items: AppleMusicResource[] = data?.results?.[apiType]?.data || []
      if (items.length === 0) return { loadType: 'empty', data: {} }

      const results = items
        .map((item) => {
          if (searchType === 'track') return this.buildTrack(item)
          return this.buildMetadataCollection(item, searchType)
        })
        .filter((t): t is TrackData => !!t)

      return { loadType: 'search', data: results }
    } catch (e: unknown) {
      return {
        loadType: 'error',
        exception: { message: (e as Error).message, severity: 'fault' }
      }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    const pattern = this.patterns[0]
    if (!pattern) return { loadType: 'empty', data: {} }

    const match = pattern.exec(url)
    if (!match) return { loadType: 'empty', data: {} }

    const country = match[1]?.toUpperCase() || this.country
    const type = match[2]
    const id = match[3]
    const altTrackId = match[4]

    if (!id) return { loadType: 'empty', data: {} }

    try {
      if (type === 'song' || (type === 'album' && altTrackId)) {
        return await this.resolveTrack(altTrackId || id, country)
      }
      if (type === 'album') return await this.resolveAlbum(id, country)
      if (type === 'playlist') return await this.resolvePlaylist(id, country)
      if (type === 'artist') return await this.resolveArtist(id, country)
      return { loadType: 'empty', data: {} }
    } catch (e: unknown) {
      return {
        loadType: 'error',
        exception: { message: (e as Error).message, severity: 'fault' }
      }
    }
  }

  private async resolveTrack(
    id: string,
    country: string
  ): Promise<SourceResult> {
    const data = await this.apiRequest<{ data: AppleMusicResource[] }>(
      `/catalog/${country}/songs/${id}?extend=artistUrl,editorialVideo&include=albums`
    )
    const song = data?.data?.[0]
    if (!song) return { loadType: 'empty', data: {} }

    const track = this.buildTrack(song)
    if (!track) return { loadType: 'empty', data: {} }

    return { loadType: 'track', data: track }
  }

  private async resolveAlbum(
    id: string,
    country: string
  ): Promise<SourceResult> {
    const data = await this.apiRequest<{ data: AppleMusicResource[] }>(
      `/catalog/${country}/albums/${id}?extend=artistUrl,editorialVideo`
    )
    const album = data?.data?.[0]
    if (!album) return { loadType: 'empty', data: {} }

    const tracks = await this.paginate(
      album,
      `/catalog/${country}/albums/${id}/tracks`
    )
    return {
      loadType: 'playlist',
      data: {
        info: {
          name: album.attributes?.name || 'Unknown Album',
          selectedTrack: 0
        },
        tracks,
        pluginInfo: {
          type: 'album',
          identifier: id,
          url:
            album.attributes?.url ??
            `https://music.apple.com/${country}/album/${id}`,
          artworkUrl: this.parseArtwork(album.attributes?.artwork) || '',
          author: album.attributes?.artistName?.trim() || '',
          authorUrl: (album.attributes as any)?.artistUrl || null,
          isAlbum: true,
          createdAt: (album.attributes as any)?.releaseDate || null,
          totalTracks: album.attributes?.trackCount ?? tracks.length,
          isPartial:
            (album.attributes?.trackCount ?? tracks.length) > tracks.length
        }
      }
    }
  }

  private async resolvePlaylist(
    id: string,
    country: string
  ): Promise<SourceResult> {
    const data = await this.apiRequest<{ data: AppleMusicResource[] }>(
      `/catalog/${country}/playlists/${id}?extend=editorialVideo`
    )
    const playlist = data?.data?.[0]
    if (!playlist) return { loadType: 'empty', data: {} }

    const tracks = await this.paginate(
      playlist,
      `/catalog/${country}/playlists/${id}/tracks?extend=artistUrl`
    )
    return {
      loadType: 'playlist',
      data: {
        info: {
          name: playlist.attributes?.name || 'Unknown Playlist',
          selectedTrack: 0
        },
        tracks,
        pluginInfo: {
          type: 'playlist',
          identifier: id,
          url:
            playlist.attributes?.url ??
            `https://music.apple.com/${country}/playlist/${id}`,
          artworkUrl: this.parseArtwork(playlist.attributes?.artwork) || '',
          author: playlist.attributes?.curatorName?.trim() || '',
          updatedAt: (playlist.attributes as any)?.lastModifiedDate || null,
          totalTracks:
            playlist.relationships?.tracks?.meta?.total ?? tracks.length,
          isPartial:
            (playlist.relationships?.tracks?.meta?.total ?? tracks.length) >
            tracks.length
        }
      }
    }
  }

  private async resolveArtist(
    id: string,
    country: string
  ): Promise<SourceResult> {
    const data = await this.apiRequest<{ data: AppleMusicResource[] }>(
      `/catalog/${country}/artists/${id}?extend=editorialVideo`
    )
    const artist = data?.data?.[0]
    if (!artist) return { loadType: 'empty', data: {} }

    const topSongs = await this.apiRequest<{ data: AppleMusicResource[] }>(
      `/catalog/${country}/artists/${id}/view/top-songs`
    )
    const tracks = (topSongs?.data || [])
      .map((t) => this.buildTrack(t))
      .filter((t): t is TrackData => !!t)

    return {
      loadType: 'playlist',
      data: {
        info: {
          name: `${artist.attributes?.name}'s Top Tracks`,
          selectedTrack: 0
        },
        tracks,
        pluginInfo: {
          type: 'artist',
          identifier: id,
          url:
            artist.attributes?.url ??
            `https://music.apple.com/${country}/artist/${id}`,
          artworkUrl: this.parseArtwork(artist.attributes?.artwork) || '',
          author: artist.attributes?.name?.trim() || '',
          totalTracks: tracks.length
        }
      }
    }
  }

  private async paginate(
    parent: AppleMusicResource,
    path: string
  ): Promise<TrackData[]> {
    const baseTracks = parent.relationships?.tracks?.data || []
    const total = parent.relationships?.tracks?.meta?.total || baseTracks.length
    const limit = 300
    const pages = Math.ceil(total / limit)
    const maxPages =
      parent.type === 'albums' ? this.albumPageLimit : this.playlistPageLimit
    const allowed = maxPages > 0 ? Math.min(pages, maxPages) : pages

    const artwork =
      parent.type === 'albums'
        ? this.parseArtwork(parent.attributes?.artwork)
        : null
    const editorialVideo = this.extractVideoUrl(parent.attributes)

    const results = baseTracks
      .map((t) => this.buildTrack(t, artwork, editorialVideo))
      .filter((t): t is TrackData => !!t)

    for (let i = 1; i < allowed; i++) {
      const pageData = await this.apiRequest<{ data: AppleMusicResource[] }>(
        `${path}${path.includes('?') ? '&' : '?'}limit=${limit}&offset=${i * limit}`
      )
      if (pageData?.data) {
        results.push(
          ...pageData.data
            .map((t) => this.buildTrack(t, artwork, editorialVideo))
            .filter((t): t is TrackData => !!t)
        )
      }
    }

    return results
  }

  private buildTrack(
    item: AppleMusicResource,
    artworkOverride?: string | null,
    videoOverride?: string | null
  ): TrackData | null {
    const attr = item.attributes
    if (!attr) return null

    const artwork = artworkOverride || this.parseArtwork(attr.artwork)
    const isExplicit = attr.contentRating === 'explicit'
    const trackUri = attr.url
      ? `${attr.url}${attr.url.includes('?') ? '&' : '?'}explicit=${isExplicit}`
      : ''

    const info: TrackInfo = {
      identifier: item.id,
      isSeekable: true,
      author: attr.artistName || 'Unknown',
      length: attr.durationInMillis || 0,
      isStream: false,
      position: 0,
      title: attr.name || 'Unknown',
      uri: trackUri,
      artworkUrl: artwork,
      isrc: attr.isrc || null,
      sourceName: 'applemusic'
    }

    return {
      encoded: encodeTrack({ ...info, details: [] }),
      info,
      pluginInfo: {
        albumName: attr.albumName,
        previewUrl: attr.previews?.[0]?.url,
        hlsVideoUrl: videoOverride || this.extractVideoUrl(attr)
      }
    }
  }

  private buildMetadataCollection(
    item: AppleMusicResource,
    type: string
  ): TrackData {
    const attr = item.attributes
    const info: TrackInfo = {
      identifier: item.id,
      isSeekable: type !== 'artist',
      author: attr?.artistName || attr?.curatorName || 'Apple Music',
      length: 0,
      isStream: false,
      position: 0,
      title: attr?.name || 'Unknown',
      uri: attr?.url || '',
      artworkUrl: this.parseArtwork(attr?.artwork),
      isrc: null,
      sourceName: 'applemusic'
    }

    return {
      encoded: encodeTrack({ ...info, details: [] }),
      info,
      pluginInfo: { type, trackCount: attr?.trackCount }
    }
  }

  private parseArtwork(artwork?: {
    url: string
    width: number
    height: number
  }): string | null {
    if (!artwork?.url) return null
    return artwork.url
      .replace('{w}', artwork.width.toString())
      .replace('{h}', artwork.height.toString())
  }

  private extractVideoUrl(attr?: AppleMusicAttributes): string | null {
    const ev = attr?.editorialVideo
    if (!ev) return null
    return (
      ev.motionDetailSquare?.video ||
      ev.motionDetailTall?.video ||
      ev.motionSquareVideo1x1?.video ||
      ev.motionArtistFullscreen16x9?.video ||
      ev.motionArtistSquare1x1?.video ||
      ev.motionArtistSquare?.video ||
      ev.motionArtistFullscreen?.video ||
      null
    )
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    const isExplicit = decodedTrack.uri?.includes('explicit=true')
    let query = `${decodedTrack.title} ${decodedTrack.author}`
    if (isExplicit)
      query += this.allowExplicit ? ' official video' : ' clean version'

    const sources = this.nodelink.sources
    if (!sources) {
      return {
        exception: { message: 'Sources not available.', severity: 'fault' }
      }
    }

    const searchResult = await sources.searchWithDefault(
      decodedTrack.isrc ? `"${decodedTrack.isrc}"` : query
    )
    const candidates =
      searchResult.loadType === 'search' ? searchResult.data : []
    const bestMatch = getBestMatch(candidates, decodedTrack, {
      allowExplicit: this.allowExplicit
    })

    if (!bestMatch) {
      return {
        exception: { message: 'No suitable match found.', severity: 'fault' }
      }
    }

    const stream = await sources.getTrackUrl(
      bestMatch.info as unknown as TrackInfo
    )
    return {
      newTrack: { info: bestMatch.info as unknown as TrackInfo },
      ...stream
    }
  }

  public async loadStream(): Promise<TrackStreamResult> {
    return {
      exception: {
        message:
          'Direct stream loading is not supported by Apple Music source.',
        severity: 'common'
      }
    }
  }
}
