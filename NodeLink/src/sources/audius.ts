import type { Readable } from 'node:stream'
import type { AudiusSourceConfig } from '../typings/config/config.types.ts'
import type {
  AudiusApiResponse,
  AudiusArtwork,
  AudiusPlaylist,
  AudiusTrack,
  AudiusUser
} from '../typings/sources/audius.types.ts'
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
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

const AUDIUS_API_BASE = 'https://discoveryprovider.audius.co'

const ARTWORK_SIZES: Array<keyof AudiusArtwork> = [
  '1000x1000',
  '480x480',
  '150x150'
]

export default class AudiusSource implements SourceInstance {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'audius.track.resolve',
      name: 'Audius Track URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://audius.co/deadmau5/deadmau5-unlucky-work-in-progress-333797'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'deadmau5 - Unlucky' },
          author: { op: 'matches', value: 'deadmau5' },
          sourceName: { op: 'equals', value: 'audius' }
        }
      }
    },
    {
      id: 'audius.playlist.resolve',
      name: 'Audius Playlist URL resolution',
      input: {
        type: 'resolve',
        value:
          'https://audius.co/FoxMusic/playlist/audius-electronic-hits-43797'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 2 },
        metadata: {
          sourceName: { op: 'equals', value: 'audius' }
        }
      }
    },
    {
      id: 'audius.search.ausearch',
      name: 'Audius Search query (ausearch:)',
      input: {
        type: 'search',
        value: 'deadmau5',
        searchType: 'ausearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 }
      }
    }
  ]

  private readonly nodelink: WorkerNodeLink

  private readonly config: AudiusSourceConfig

  public readonly searchTerms = ['ausearch']

  public readonly patterns = [
    /^https?:\/\/(?:open\.)?audius\.co\/([^/]+)\/([^/?#]+)(?:\?.*)?$/i,
    /^https?:\/\/(?:open\.)?audius\.co\/([^/]+)\/playlist\/([^/?#]+)(?:\?.*)?$/i,
    /^https?:\/\/(?:open\.)?audius\.co\/([^/]+)\/album\/([^/?#]+)(?:\?.*)?$/i,
    /^https?:\/\/(?:open\.)?audius\.co\/([^/?#]+)(?:\?.*)?$/i
  ]

  public readonly priority = 90

  private appName: string | null = null

  private apiKey: string | null = null

  private playlistLoadLimit = 100

  private albumLoadLimit = 100

  constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = (nodelink.options.sources?.audius || {
      enabled: false,
      appName: '',
      apiKey: '',
      apiSecret: '',
      playlistLoadLimit: 100,
      albumLoadLimit: 100
    }) as AudiusSourceConfig
    this.streamCapabilities = {
      protocols: ['http', 'https'],
      formats: ['mp3'],
      codecs: ['mpeg']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    try {
      this.appName = this.config.appName || null
      this.apiKey = this.config.apiKey || null
      this.playlistLoadLimit = this.config.playlistLoadLimit ?? 100
      this.albumLoadLimit = this.config.albumLoadLimit ?? 100

      logger('info', 'Audius', 'Audius source initialized successfully.')
      return true
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Audius', `Failed to initialize Audius: ${message}`)
      return false
    }
  }

  private async _apiRequest<T>(endpoint: string): Promise<T | null> {
    try {
      const url = endpoint.startsWith('http')
        ? endpoint
        : `${AUDIUS_API_BASE}${endpoint}`
      const urlObj = new URL(url)

      if (this.appName) urlObj.searchParams.set('app_name', this.appName)
      if (this.apiKey) urlObj.searchParams.set('apiKey', this.apiKey)

      const res = await http1makeRequest(urlObj.toString(), {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'NodeLink (https://github.com/NodeLink/NodeLink)'
        }
      })

      if (res.statusCode !== 200) {
        logger('error', 'Audius', `Discovery node error: ${res.statusCode}`)
        return null
      }

      const body = res.body as AudiusApiResponse<T>
      return body?.data || (body as unknown as T)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Audius', `Request to ${endpoint} failed: ${message}`)
      return null
    }
  }

  private _getArtworkUrl(artwork?: AudiusArtwork | string): string | null {
    if (!artwork) return null

    if (typeof artwork === 'string' && artwork.trim()) {
      return artwork.startsWith('/') ? `https://audius.co${artwork}` : artwork
    }

    if (typeof artwork === 'object') {
      for (const size of ARTWORK_SIZES) {
        const url = artwork[size]
        if (url) {
          return url.startsWith('/') ? `https://audius.co${url}` : url
        }
      }
    }

    return null
  }

  private _buildTrack(trackData: AudiusTrack): TrackData | null {
    if (!trackData?.id || !trackData?.title) return null

    const trackInfo: TrackInfo = {
      identifier: trackData.id,
      isSeekable: true,
      author: trackData.user?.name || 'Unknown',
      length: Math.round((trackData.duration || 0) * 1000),
      isStream: false,
      position: 0,
      title: trackData.title,
      uri: trackData.permalink
        ? `https://audius.co${trackData.permalink}`
        : `https://audius.co/track/${trackData.id}`,
      artworkUrl: this._getArtworkUrl(trackData.artwork),
      isrc: null,
      sourceName: 'audius'
    }

    return {
      encoded: encodeTrack({ ...trackInfo, details: [] }),
      info: trackInfo,
      pluginInfo: {}
    }
  }

  public async search(
    query: string,
    _sourceTerm?: string
  ): Promise<SourceResult> {
    try {
      const limit = this.nodelink.options.search.maxResults || 10
      const endpoint = `/v1/tracks/search?query=${encodeURIComponent(query)}&limit=${limit}`
      const data = await this._apiRequest<AudiusTrack[]>(endpoint)

      if (!data || data.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const tracks = data
        .map((item) => this._buildTrack(item))
        .filter((t): t is TrackData => t !== null)

      if (tracks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      return { loadType: 'search', data: tracks }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    try {
      const isAudius = this.patterns.some((pattern) => pattern.test(url))
      if (!isAudius) {
        return { loadType: 'empty', data: {} }
      }

      const resolveData = await this._apiRequest<
        AudiusTrack | AudiusPlaylist | AudiusPlaylist[] | AudiusUser
      >(`/v1/resolve?url=${encodeURIComponent(url)}`)

      if (resolveData) {
        if (
          !Array.isArray(resolveData) &&
          ('track_id' in resolveData ||
            ('id' in resolveData && 'title' in resolveData))
        ) {
          const track = this._buildTrack(resolveData as AudiusTrack)
          if (track) return { loadType: 'track', data: track }
        }

        const playlistItem = Array.isArray(resolveData)
          ? resolveData[0]
          : resolveData
        if (
          playlistItem &&
          'id' in playlistItem &&
          ('playlist_name' in playlistItem || 'is_album' in playlistItem)
        ) {
          const pl = playlistItem as AudiusPlaylist
          const limit = pl.is_album
            ? this.albumLoadLimit
            : this.playlistLoadLimit
          const tracks = await this._loadPlaylistTracks(pl.id, limit)
          const isComplete = tracks.length < limit
          return {
            loadType: 'playlist',
            data: {
              info: {
                name:
                  pl.playlist_name ||
                  (pl.is_album ? 'Audius Album' : 'Audius Playlist'),
                selectedTrack: 0
              },
              tracks,
              pluginInfo: {
                totalTracks: isComplete ? tracks.length : null,
                ...(isComplete ? { isPartial: false } : {})
              }
            }
          }
        }

        if (
          !Array.isArray(resolveData) &&
          'handle' in resolveData &&
          typeof resolveData.handle === 'string'
        ) {
          return await this._resolveArtist(resolveData.handle)
        }
      }

      const playlistPattern = this.patterns[1]
      const playlistMatch = playlistPattern?.exec(url)
      if (playlistMatch) {
        const [, artist, slug] = playlistMatch.map((p) =>
          p ? decodeURIComponent(p) : ''
        )
        if (artist && slug) return await this._resolvePlaylist(artist, slug)
      }

      const albumPattern = this.patterns[2]
      const albumMatch = albumPattern?.exec(url)
      if (albumMatch) {
        const [, artist, slug] = albumMatch.map((p) =>
          p ? decodeURIComponent(p) : ''
        )
        if (artist && slug) return await this._resolveAlbum(artist, slug)
      }

      const trackPattern = this.patterns[0]
      const trackMatch = trackPattern?.exec(url)
      if (trackMatch) {
        const [, artist, slug] = trackMatch.map((p) =>
          p ? decodeURIComponent(p) : ''
        )
        if (artist && slug) return await this._resolveTrack(artist, slug)
      }

      const userPattern = this.patterns[3]
      const userMatch = userPattern?.exec(url)
      if (userMatch) {
        const [, handle] = userMatch.map((p) =>
          p ? decodeURIComponent(p) : ''
        )
        if (handle) return await this._resolveArtist(handle)
      }

      return { loadType: 'empty', data: {} }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _resolveTrack(
    artist: string,
    trackSlug: string
  ): Promise<SourceResult> {
    try {
      const searchEndpoint = `/v1/tracks/search?query=${encodeURIComponent(`${artist} ${trackSlug}`)}&limit=10`
      const data = await this._apiRequest<AudiusTrack[]>(searchEndpoint)

      if (!data || data.length === 0) {
        return {
          loadType: 'error',
          exception: { message: 'Track not found.', severity: 'common' }
        }
      }

      const expectedPath = `/${artist}/${trackSlug}`.toLowerCase()

      for (const item of data) {
        const permalink = item.permalink?.toLowerCase()
        if (
          permalink === expectedPath ||
          permalink?.endsWith(`/${trackSlug.toLowerCase()}`)
        ) {
          const track = this._buildTrack(item)
          return track
            ? { loadType: 'track', data: track }
            : { loadType: 'empty', data: {} }
        }
      }

      const first = data[0]
      if (!first) return { loadType: 'empty', data: {} }

      const track = this._buildTrack(first)
      return track
        ? { loadType: 'track', data: track }
        : { loadType: 'empty', data: {} }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _resolvePlaylist(
    artist: string,
    playlistSlug: string
  ): Promise<SourceResult> {
    try {
      const playlistData = await this._findPlaylistBySlug(artist, playlistSlug)
      if (!playlistData?.id) {
        return {
          loadType: 'error',
          exception: { message: 'Playlist not found.', severity: 'common' }
        }
      }

      const tracks = await this._loadPlaylistTracks(
        playlistData.id,
        this.playlistLoadLimit
      )
      if (tracks.length === 0) {
        return {
          loadType: 'error',
          exception: {
            message: 'Playlist contains no valid tracks.',
            severity: 'common'
          }
        }
      }

      logger(
        'info',
        'Audius',
        `Successfully loaded ${tracks.length} tracks from playlist "${playlistData.playlist_name}".`
      )

      return {
        loadType: 'playlist',
        data: {
          info: {
            name: playlistData.playlist_name || 'Audius Playlist',
            selectedTrack: 0
          },
          pluginInfo: {
            type: 'playlist',
            url: `https://audius.co/${artist}/playlist/${playlistSlug}`,
            artworkUrl: this._getArtworkUrl(playlistData.artwork),
            author: playlistData.user?.name,
            totalTracks:
              tracks.length < this.playlistLoadLimit ? tracks.length : null,
            ...(tracks.length < this.playlistLoadLimit
              ? { isPartial: false }
              : {})
          },
          tracks
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _resolveAlbum(
    artist: string,
    albumSlug: string
  ): Promise<SourceResult> {
    try {
      const albumData = await this._findAlbumBySlug(artist, albumSlug)
      if (!albumData?.id) {
        return {
          loadType: 'error',
          exception: { message: 'Album not found.', severity: 'common' }
        }
      }

      const tracks = await this._loadPlaylistTracks(
        albumData.id,
        this.albumLoadLimit
      )
      if (tracks.length === 0) {
        return {
          loadType: 'error',
          exception: {
            message: 'Album contains no valid tracks.',
            severity: 'common'
          }
        }
      }

      logger(
        'info',
        'Audius',
        `Successfully loaded ${tracks.length} tracks from album "${albumData.playlist_name}".`
      )

      return {
        loadType: 'playlist',
        data: {
          info: {
            name: albumData.playlist_name || 'Audius Album',
            selectedTrack: 0
          },
          pluginInfo: {
            type: 'album',
            url: `https://audius.co/${artist}/album/${albumSlug}`,
            artworkUrl: this._getArtworkUrl(albumData.artwork),
            author: albumData.user?.name,
            totalTracks:
              tracks.length < this.albumLoadLimit ? tracks.length : null,
            ...(tracks.length < this.albumLoadLimit ? { isPartial: false } : {})
          },
          tracks
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _resolveArtist(artist: string): Promise<SourceResult> {
    try {
      const userData = await this._apiRequest<AudiusUser[]>(
        `/v1/users/search?query=${encodeURIComponent(artist)}&limit=1`
      )

      if (!userData || userData.length === 0) {
        return {
          loadType: 'error',
          exception: { message: 'Artist not found.', severity: 'common' }
        }
      }

      const user = userData[0]
      if (!user) {
        return {
          loadType: 'error',
          exception: { message: 'Artist not found.', severity: 'common' }
        }
      }

      const tracksData = await this._apiRequest<AudiusTrack[]>(
        `/v1/users/${user.id}/tracks?limit=50`
      )

      if (!tracksData || tracksData.length === 0) {
        return {
          loadType: 'error',
          exception: {
            message: 'Artist has no public tracks.',
            severity: 'common'
          }
        }
      }

      const tracks = tracksData
        .map((item) => this._buildTrack(item))
        .filter((t): t is TrackData => t !== null)

      if (tracks.length === 0) {
        return {
          loadType: 'error',
          exception: {
            message: 'Artist has no valid playable tracks.',
            severity: 'common'
          }
        }
      }

      logger(
        'info',
        'Audius',
        `Loaded ${tracks.length} tracks for artist "${user.name || artist}".`
      )

      return {
        loadType: 'playlist',
        data: {
          info: {
            name: `${user.name || artist}'s Top Tracks`,
            selectedTrack: 0
          },
          pluginInfo: {
            type: 'artist',
            url: `https://audius.co/${artist}`,
            artworkUrl: this._getArtworkUrl(user.profile_picture),
            author: user.name
          },
          tracks
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _findPlaylistBySlug(
    artist: string,
    playlistSlug: string
  ): Promise<AudiusPlaylist | null> {
    const searchEndpoint = `/v1/playlists/search?query=${encodeURIComponent(`${artist} ${playlistSlug}`)}&limit=10`
    const data = await this._apiRequest<AudiusPlaylist[]>(searchEndpoint)

    if (!data || data.length === 0) return null

    const slugLower = playlistSlug.toLowerCase()
    for (const playlist of data) {
      if (playlist.permalink?.toLowerCase().includes(slugLower)) {
        return playlist
      }
    }

    return data[0] || null
  }

  private async _findAlbumBySlug(
    artist: string,
    albumSlug: string
  ): Promise<AudiusPlaylist | null> {
    const searchEndpoint = `/v1/playlists/search?query=${encodeURIComponent(`${artist} ${albumSlug}`)}&limit=10`
    const data = await this._apiRequest<AudiusPlaylist[]>(searchEndpoint)

    if (!data || data.length === 0) return null

    const slugLower = albumSlug.toLowerCase()
    for (const playlist of data) {
      if (
        playlist.is_album &&
        playlist.permalink?.toLowerCase().includes(slugLower)
      ) {
        return playlist
      }
    }

    for (const playlist of data) {
      if (playlist.permalink?.toLowerCase().includes(slugLower)) {
        return playlist
      }
    }

    return null
  }

  private async _loadPlaylistTracks(
    playlistId: string,
    limit: number
  ): Promise<TrackData[]> {
    const data = await this._apiRequest<AudiusTrack[]>(
      `/v1/playlists/${playlistId}/tracks?limit=${limit}`
    )

    if (!data || data.length === 0) return []

    return data
      .map((item) => this._buildTrack(item))
      .filter((t): t is TrackData => t !== null)
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    try {
      if (!decodedTrack.identifier) {
        return {
          exception: { message: 'Missing track identifier.', severity: 'fault' }
        }
      }

      const streamUrl = this._getStreamUrl(decodedTrack.identifier)
      if (!streamUrl) {
        return {
          exception: {
            message: 'Failed to construct Audius stream URL.',
            severity: 'fault'
          }
        }
      }

      logger(
        'debug',
        'Audius',
        `Resolved stream URL for ${decodedTrack.identifier}: ${streamUrl}`
      )

      return {
        url: streamUrl,
        protocol: 'http',
        format: 'mp3',
        additionalData: {}
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { exception: { message, severity: 'fault' } }
    }
  }

  private _getStreamUrl(trackId: string): string | null {
    try {
      const url = new URL(`${AUDIUS_API_BASE}/v1/tracks/${trackId}/stream`)

      if (this.appName) url.searchParams.set('app_name', this.appName)
      if (this.apiKey) url.searchParams.set('apiKey', this.apiKey)

      return url.toString()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Audius', `Stream URL construction failed: ${message}`)
      return null
    }
  }

  public async loadStream(
    _track: TrackInfo,
    url: string
  ): Promise<TrackStreamResult> {
    try {
      const res = await http1makeRequest(url, {
        method: 'GET',
        streamOnly: true
      })

      if (res.error) throw new Error(res.error)

      const contentTypeRaw = res.headers?.['content-type']
      const contentType = Array.isArray(contentTypeRaw)
        ? contentTypeRaw[0]
        : typeof contentTypeRaw === 'string'
          ? contentTypeRaw
          : 'audio/mpeg'

      const stream = res.stream as Readable

      if (!stream) {
        throw new Error('Failed to obtain readable stream from discovery node.')
      }

      stream.on('end', () => {
        stream.emit('finishBuffering')
      })

      stream.on('error', (err) => {
        logger('error', 'Audius', `Readable stream error: ${err.message}`)
      })

      return {
        stream,
        type: contentType
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Audius', `Stream fetch failed: ${message}`)
      return { exception: { message, severity: 'fault' } }
    }
  }
}
