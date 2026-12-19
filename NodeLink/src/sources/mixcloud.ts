import { PassThrough } from 'node:stream'
import HLSHandler from '../playback/hls/HLSHandler.ts'
import type {
  MixcloudCachedUrlResult,
  MixcloudDecodedTrack,
  MixcloudLoadStreamAdditionalData,
  MixcloudLoadStreamResult,
  MixcloudNodeLinkContext,
  MixcloudPlaylistLookupResponse,
  MixcloudPlaylistPatternGroups,
  MixcloudSearchItem,
  MixcloudSearchResponse,
  MixcloudSourceResult,
  MixcloudTrackData,
  MixcloudTrackLookupResponse,
  MixcloudTrackNode,
  MixcloudTrackPatternGroups,
  MixcloudUserCollection,
  MixcloudUserCollectionType,
  MixcloudUserLookupResponse,
  MixcloudUserPatternGroups
} from '../typings/sources/mixcloud.types.ts'
import type {
  TrackInfo,
  TrackStreamResult
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger, makeRequest } from '../utils.ts'

const DECRYPTION_KEY = 'IFYOUWANTTHEARTISTSTOGETPAIDDONOTDOWNLOADFROMMIXCLOUD'
const MIXCLOUD_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0'
const DEFAULT_MAX_RESULTS = 10
const DEFAULT_MAX_PLAYLIST_LENGTH = 1000

export default class MixcloudSource {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'mixcloud.track.resolve',
      name: 'Mixcloud Track URL resolution',
      input: {
        type: 'resolve',
        value: 'https://www.mixcloud.com/kubozuzula/chillout-with-chopin/'
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: { op: 'matches', value: 'Chillout With Chopin' },
          author: { op: 'matches', value: 'Kubo Zuzula' },
          sourceName: { op: 'equals', value: 'mixcloud' }
        }
      }
    },
    {
      id: 'mixcloud.search.mcsearch',
      name: 'Mixcloud Search query (mcsearch:)',
      input: {
        type: 'search',
        value: 'chillout',
        searchType: 'mcsearch'
      },
      expect: {
        result: { type: 'search' },
        collection: { minItems: 1 }
      }
    }
  ]

  public readonly nodelink: MixcloudNodeLinkContext

  public readonly config: MixcloudNodeLinkContext['options']

  public readonly patterns: RegExp[]

  public readonly searchTerms: string[]

  public readonly priority: number

  public constructor(nodelink: MixcloudNodeLinkContext) {
    this.nodelink = nodelink
    this.config = nodelink.options
    this.patterns = [
      /^https?:\/\/(?:(?:www|beta|m)\.)?mixcloud\.com\/(?<user>[^/]+)\/(?!stream|uploads|favorites|listens|playlists)(?<slug>[^/]+)\/?/i,
      /^https?:\/\/(?:(?:www|beta|m)\.)?mixcloud\.com\/(?<user>[^/]+)\/playlists\/(?<playlist>[^/]+)\/?/i,
      /^https?:\/\/(?:(?:www|beta|m)\.)?mixcloud\.com\/(?<id>[^/]+)\/(?<type>uploads|favorites|listens|stream)?\/?/i
    ]
    this.searchTerms = ['mcsearch']
    this.priority = 90
    this.streamCapabilities = {
      heavyByDefault: true,
      protocols: ['hls', 'https'],
      formats: ['mpegts', 'm4a'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    return true
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  private parseObjectBody<T extends object>(body: unknown): T | null {
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return body as T
    }

    if (typeof body === 'string') {
      try {
        const parsed = JSON.parse(body)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as T)
          : null
      } catch {
        return null
      }
    }

    return null
  }

  private emptyResult(): MixcloudSourceResult {
    return { loadType: 'empty', data: {} }
  }

  private errorResult(message: string): MixcloudSourceResult {
    return { loadType: 'error', exception: { message, severity: 'fault' } }
  }

  private isTrackResult(
    result: MixcloudSourceResult
  ): result is { loadType: 'track'; data: MixcloudTrackData } {
    return (
      result.loadType === 'track' &&
      typeof result.data === 'object' &&
      result.data !== null &&
      'pluginInfo' in result.data
    )
  }

  private async _request(query: string): Promise<HttpRequestResult> {
    const apiUrl = `https://app.mixcloud.com/graphql?query=${encodeURIComponent(query)}`
    return makeRequest(apiUrl, {
      method: 'GET',
      headers: {
        'User-Agent': MIXCLOUD_USER_AGENT
      }
    })
  }

  private toMilliseconds(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.round(value * 1000))
      : 0
  }

  private getMixcloudPathParts(url: string): string[] {
    return (url.split('mixcloud.com/')[1] || '').split('/').filter(Boolean)
  }

  private _parseTrackData(data: MixcloudTrackNode): MixcloudTrackData {
    const pathParts = this.getMixcloudPathParts(data.url || '')
    const identifier = `${pathParts[0] || 'unknown'}_${pathParts[1] || 'unknown'}`

    const info: TrackInfo = {
      identifier,
      isSeekable: true,
      author: data.owner?.displayName || pathParts[0] || 'unknown',
      length: this.toMilliseconds(data.audioLength),
      isStream: false,
      position: 0,
      title: data.name || 'Unknown',
      uri: data.url || `https://www.mixcloud.com/${identifier}`,
      artworkUrl: data.picture?.url || null,
      isrc: null,
      sourceName: 'mixcloud'
    }

    const encodedInput: TrackEncodeInput = { ...info, details: [] }

    return {
      encoded: encodeTrack(encodedInput),
      info,
      pluginInfo: {
        encryptedHls: data.streamInfo?.hlsUrl,
        encryptedUrl: data.streamInfo?.url
      }
    }
  }

  public async search(query: string): Promise<MixcloudSourceResult> {
    try {
      const apiUrl = `https://api.mixcloud.com/search/?q=${encodeURIComponent(query)}&type=cloudcast`
      const response = await http1makeRequest(apiUrl, {
        headers: { 'User-Agent': MIXCLOUD_USER_AGENT },
        disableBodyCompression: true
      })

      if (response.error) {
        throw new Error(response.error)
      }

      const body = this.parseObjectBody<MixcloudSearchResponse>(response.body)
      if (response.statusCode !== 200 || !body?.data) {
        logger(
          'warn',
          'Mixcloud',
          `Search API returned status ${response.statusCode}`
        )
        return this.emptyResult()
      }

      if (body.data.length === 0) return this.emptyResult()

      const tracks = body.data
        .map((item: MixcloudSearchItem) => {
          const pathParts = this.getMixcloudPathParts(item.url || '')
          const info: TrackInfo = {
            identifier: `${pathParts[0] || 'unknown'}_${pathParts[1] || 'unknown'}`,
            isSeekable: true,
            author: item.user?.name || pathParts[0] || 'unknown',
            length: this.toMilliseconds(item.audio_length),
            isStream: false,
            position: 0,
            title: item.name || 'Unknown',
            uri: item.url || '',
            artworkUrl: item.pictures?.large || item.pictures?.medium || null,
            isrc: null,
            sourceName: 'mixcloud'
          }
          const encodedInput: TrackEncodeInput = { ...info, details: [] }
          return {
            encoded: encodeTrack(encodedInput),
            info,
            pluginInfo: {} as Record<string, unknown>
          }
        })
        .filter((track) => track.info.uri.length > 0)
        .slice(0, this.config.search.maxResults || DEFAULT_MAX_RESULTS)

      if (tracks.length === 0) return this.emptyResult()

      return { loadType: 'search', data: tracks }
    } catch (error) {
      logger(
        'error',
        'Mixcloud',
        `Search failed: ${this.getErrorMessage(error)}`
      )
      return this.emptyResult()
    }
  }

  private _decrypt(ciphertextB64: string): string {
    const ciphertext = Buffer.from(ciphertextB64, 'base64')
    const key = Buffer.from(DECRYPTION_KEY)
    const decrypted = Buffer.alloc(ciphertext.length)

    for (let i = 0; i < ciphertext.length; i++) {
      decrypted[i] = (ciphertext[i] ?? 0) ^ (key[i % key.length] ?? 0)
    }

    return decrypted.toString('utf-8')
  }

  public async resolve(url: string): Promise<MixcloudSourceResult> {
    if (this.patterns[0]?.test(url)) return this._resolveTrack(url)
    if (this.patterns[1]?.test(url)) return this._resolvePlaylist(url)
    if (this.patterns[2]?.test(url)) return this._resolveUser(url)
    return this.emptyResult()
  }

  private async _resolveTrack(url: string): Promise<MixcloudSourceResult> {
    const pattern = this.patterns[0]
    if (!pattern) return this.emptyResult()
    const match = url.match(pattern)
    const groups = (match?.groups || {}) as MixcloudTrackPatternGroups
    const username = groups.user
    const slug = groups.slug

    if (!username || !slug) return this.emptyResult()

    try {
      const query = `{
        cloudcastLookup(lookup: {username: "${username}", slug: "${slug}"}) {
          audioLength
          name
          url
          owner { displayName username }
          picture(width: 1024, height: 1024) { url }
          streamInfo { hlsUrl url }
          restrictedReason
        }
      }`

      const response = await this._request(query)
      const body = this.parseObjectBody<MixcloudTrackLookupResponse>(
        response.body
      )

      const cloudcast = body?.data?.cloudcastLookup
      if (response.statusCode !== 200 || !cloudcast) return this.emptyResult()

      if (cloudcast.restrictedReason) {
        throw new Error(`Track restricted: ${cloudcast.restrictedReason}`)
      }

      return {
        loadType: 'track',
        data: this._parseTrackData(cloudcast)
      }
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'Mixcloud', `Track resolution failed: ${message}`)
      return this.errorResult(message)
    }
  }

  private async _resolvePlaylist(url: string): Promise<MixcloudSourceResult> {
    const pattern = this.patterns[1]
    if (!pattern) return this.emptyResult()
    const match = url.match(pattern)
    const groups = (match?.groups || {}) as MixcloudPlaylistPatternGroups
    const user = groups.user
    const slug = groups.playlist
    if (!user || !slug) return this.emptyResult()

    try {
      const queryTemplate = (cursor: string | null): string => `{
        playlistLookup(lookup: {username: "${user}", slug: "${slug}"}) {
          name
          items(first: 100${cursor ? `, after: "${cursor}"` : ''}) {
            edges {
              node {
                cloudcast {
                  audioLength
                  name
                  url
                  owner { displayName username }
                  picture(width: 1024, height: 1024) { url }
                  streamInfo { hlsUrl url }
                }
              }
            }
            pageInfo { endCursor hasNextPage }
          }
        }
      }`

      const tracks: MixcloudTrackData[] = []
      let cursor: string | null = null
      let hasNextPage = false
      let stoppedEarly = false
      let playlistName = 'Mixcloud Playlist'
      const maxTracks =
        this.config.playback.maxPlaylistLength || DEFAULT_MAX_PLAYLIST_LENGTH

      while (tracks.length < maxTracks) {
        const response = await this._request(queryTemplate(cursor))
        const body = this.parseObjectBody<MixcloudPlaylistLookupResponse>(
          response.body
        )
        const playlist = body?.data?.playlistLookup
        if (response.statusCode !== 200 || !playlist?.items) {
          if (tracks.length > 0) stoppedEarly = true
          break
        }

        playlistName = playlist.name || playlistName
        const edges = playlist.items.edges || []

        for (const edge of edges) {
          const track = edge.node?.cloudcast
          if (!track?.url) continue
          if (tracks.length >= maxTracks) {
            stoppedEarly = true
            break
          }
          tracks.push(this._parseTrackData(track))
        }

        cursor = playlist.items.pageInfo?.endCursor || null
        hasNextPage = playlist.items.pageInfo?.hasNextPage === true

        if (tracks.length >= maxTracks) {
          if (hasNextPage) stoppedEarly = true
          break
        }
        if (!hasNextPage) break
      }

      if (tracks.length === 0) return this.emptyResult()

      const isPartial = stoppedEarly || hasNextPage

      return {
        loadType: 'playlist',
        data: {
          info: { name: playlistName, selectedTrack: 0 },
          pluginInfo: {
            totalTracks: isPartial ? null : tracks.length,
            isPartial
          },
          tracks
        }
      }
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'Mixcloud', `Playlist resolution failed: ${message}`)
      return this.errorResult(message)
    }
  }

  private async _resolveUser(url: string): Promise<MixcloudSourceResult> {
    const pattern = this.patterns[2]
    if (!pattern) return this.emptyResult()
    const match = url.match(pattern)
    const groups = (match?.groups || {}) as MixcloudUserPatternGroups
    const username = groups.id
    const type: MixcloudUserCollectionType = groups.type || 'uploads'
    if (!username) return this.emptyResult()

    try {
      const queryType: MixcloudUserCollectionType =
        type === 'stream' ? 'stream' : type
      const streamFragment =
        '... on Cloudcast { audioLength name url owner { displayName username } picture(width: 1024, height: 1024) { url } streamInfo { hlsUrl url } }'

      const queryTemplate = (cursor: string | null): string => `{
        userLookup(lookup: {username: "${username}"}) {
          displayName
          ${queryType}(first: 100${cursor ? `, after: "${cursor}"` : ''}) {
            edges {
              node {
                ${type === 'stream' ? streamFragment : 'audioLength name url owner { displayName username } picture(width: 1024, height: 1024) { url } streamInfo { hlsUrl url }'}
              }
            }
            pageInfo { endCursor hasNextPage }
          }
        }
      }`

      const tracks: MixcloudTrackData[] = []
      let cursor: string | null = null
      let hasNextPage = false
      let stoppedEarly = false
      let userDisplayName = username
      const maxTracks =
        this.config.playback.maxPlaylistLength || DEFAULT_MAX_PLAYLIST_LENGTH

      while (tracks.length < maxTracks) {
        const response = await this._request(queryTemplate(cursor))
        const body = this.parseObjectBody<MixcloudUserLookupResponse>(
          response.body
        )
        const userLookup = body?.data?.userLookup
        const list = userLookup?.[queryType] as
          | MixcloudUserCollection
          | undefined
        if (response.statusCode !== 200 || !list) {
          if (tracks.length > 0) stoppedEarly = true
          break
        }

        userDisplayName = userLookup?.displayName || userDisplayName
        const edges = list.edges || []

        for (const edge of edges) {
          const node = edge.node
          if (!node?.url) continue
          if (tracks.length >= maxTracks) {
            stoppedEarly = true
            break
          }
          tracks.push(this._parseTrackData(node))
        }

        cursor = list.pageInfo?.endCursor || null
        hasNextPage = list.pageInfo?.hasNextPage === true

        if (tracks.length >= maxTracks) {
          if (hasNextPage) stoppedEarly = true
          break
        }
        if (!hasNextPage) break
      }

      if (tracks.length === 0) return this.emptyResult()

      const isPartial = stoppedEarly || hasNextPage

      return {
        loadType: 'playlist',
        data: {
          info: { name: `${userDisplayName} (${type})`, selectedTrack: 0 },
          pluginInfo: {
            totalTracks: isPartial ? null : tracks.length,
            isPartial
          },
          tracks
        }
      }
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'Mixcloud', `User resolution failed: ${message}`)
      return this.errorResult(message)
    }
  }

  public async getTrackUrl(
    decodedTrack: MixcloudDecodedTrack,
    _itag?: number,
    forceRefresh = false
  ): Promise<MixcloudCachedUrlResult> {
    if (!forceRefresh) {
      const cached =
        this.nodelink.trackCacheManager?.get<MixcloudCachedUrlResult>(
          'mixcloud',
          decodedTrack.identifier
        )
      if (cached) return cached
    }

    let encryptedHls = decodedTrack.pluginInfo?.encryptedHls
    let encryptedUrl = decodedTrack.pluginInfo?.encryptedUrl

    if (!encryptedHls && !encryptedUrl) {
      const resolved = await this._resolveTrack(decodedTrack.uri)
      if (this.isTrackResult(resolved)) {
        encryptedHls = resolved.data.pluginInfo.encryptedHls
        encryptedUrl = resolved.data.pluginInfo.encryptedUrl
      }
    }

    let result: MixcloudCachedUrlResult | null = null

    if (encryptedHls) {
      result = {
        url: this._decrypt(encryptedHls),
        protocol: 'hls',
        format: 'mpegts'
      }
    } else if (encryptedUrl) {
      result = {
        url: this._decrypt(encryptedUrl),
        protocol: 'https',
        format: 'm4a'
      }
    }

    if (!result) {
      throw new Error('No stream URL available for Mixcloud track')
    }

    this.nodelink.trackCacheManager?.set(
      'mixcloud',
      decodedTrack.identifier,
      result
    )

    return result
  }

  public async loadStream(
    _decodedTrack: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: MixcloudLoadStreamAdditionalData
  ): Promise<MixcloudLoadStreamResult> {
    try {
      if (protocol === 'hls') {
        const stream = new HLSHandler(url, {
          type: 'mpegts',
          strategy: 'segmented',
          localAddress: this.nodelink.routePlanner?.getIP?.() ?? null,
          headers: {
            'User-Agent': MIXCLOUD_USER_AGENT,
            Referer: 'https://www.mixcloud.com/'
          },
          startTime: additionalData?.startTime || 0
        })
        return { stream, type: 'mpegts' }
      }

      const response = await http1makeRequest(url, {
        method: 'GET',
        streamOnly: true,
        headers: {
          'User-Agent': MIXCLOUD_USER_AGENT,
          Referer: 'https://www.mixcloud.com/'
        }
      })

      if (response.error || !response.stream) {
        throw new Error(response.error || 'Failed to get stream')
      }

      const stream = new PassThrough()

      response.stream.on('data', (chunk) => {
        if (!stream.destroyed) {
          stream.write(chunk)
        }
      })

      response.stream.on('end', () => {
        if (!stream.writableEnded) {
          stream.emit('finishBuffering')
          stream.end()
        }
      })

      response.stream.on('error', (error) => {
        logger(
          'error',
          'Mixcloud',
          `Upstream stream error: ${this.getErrorMessage(error)}`
        )
        if (!stream.destroyed) {
          stream.destroy(
            error instanceof Error ? error : new Error(String(error))
          )
        }
      })

      return { stream, type: 'm4a' } as TrackStreamResult & { type: string }
    } catch (error) {
      const message = this.getErrorMessage(error)
      logger('error', 'Mixcloud', `Failed to load stream: ${message}`)
      return { exception: { message, severity: 'fault' } }
    }
  }
}
