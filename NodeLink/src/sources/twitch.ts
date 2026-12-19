import { PassThrough, type Readable } from 'node:stream'
import HLSHandler from '../playback/hls/HLSHandler.ts'
import type {
  SourceInstance,
  SourceResult,
  TrackData,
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
  TwitchClipNode,
  TwitchGraphQLOperation,
  TwitchGraphQLResponse,
  TwitchPlaybackAccessToken,
  TwitchVodNode
} from '../typings/sources/twitch.types.ts'
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

const TWITCH_GQL_URL = 'https://gql.twitch.tv/gql'

const TWITCH_USHER_URL = 'https://usher.ttvnw.net'

export default class TwitchSource
  implements SourceInstance, SourceVariantHandler
{
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'twitch.clip.stream',
      name: 'Twitch clip video playback',
      input: {
        type: 'resolve',
        value: 'https://clips.twitch.tv/DelightfulManlyCobblerLitty'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          author: {
            op: 'matches',
            value: 'ESLCS'
          },
          sourceName: {
            op: 'equals',
            value: 'twitch'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 100000,
          validFormats: [{ container: 'mp4', codec: 'aac' }]
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'twitch.channel.clip.stream',
      name: 'Twitch channel clip URL playback',
      input: {
        type: 'resolve',
        value: 'https://www.twitch.tv/eslcs/clip/DelightfulManlyCobblerLitty'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          author: {
            op: 'matches',
            value: 'ESLCS'
          },
          sourceName: {
            op: 'equals',
            value: 'twitch'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 100000,
          validFormats: [{ container: 'mp4', codec: 'aac' }]
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'twitch.live.channel',
      name: 'Twitch live channel resolution',
      input: {
        type: 'resolve',
        value: 'https://www.twitch.tv/eslcs'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          sourceName: {
            op: 'equals',
            value: 'twitch'
          }
        },
        stream: {
          required: false,
          download: 'complete'
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    }
  ]

  private readonly nodelink: WorkerNodeLink

  public readonly patterns = [
    /^https?:\/\/clips\.twitch\.tv\/([\w%-_]+)/i,
    /^https?:\/\/(?:www\.|go\.|m\.)?twitch\.tv\/(?:[\w_]+\/clip\/([\w%-_]+)|videos\/(\d+)|([\w_]+))/i
  ]

  public readonly priority = 70

  private clientId = 'kimne78kx3ncx6brgo4mv6wki5h1ko'

  private deviceId: string | null = null

  constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.streamCapabilities = {
      heavyByDefault: true,
      protocols: ['hls', 'https'],
      formats: ['mpegts', 'mp4'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    const cm = this.nodelink.credentialManager
    if (!cm) return false

    const cachedId = cm.get<string>('twitch_client_id')
    const cachedDevice = cm.get<string>('twitch_device_id')

    if (cachedId && cachedDevice) {
      this.clientId = cachedId
      this.deviceId = cachedDevice
      logger(
        'info',
        'Twitch',
        'Successfully loaded parameters from CredentialManager.'
      )
      return true
    }

    try {
      const res = await http1makeRequest('https://www.twitch.tv/', {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/111.0',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
        }
      })

      if (res.error || res.statusCode !== 200) {
        throw new Error(
          `Twitch page fetch failed: ${res.error || res.statusCode}`
        )
      }

      const body =
        typeof res.body === 'string' ? res.body : JSON.stringify(res.body)

      const clientIdMatch = body.match(/clientId="(\w+)"/)
      if (clientIdMatch?.[1]) {
        this.clientId = clientIdMatch[1]
      } else {
        logger(
          'warn',
          'Twitch',
          'Could not extract dynamic Client-ID, using fallback.'
        )
      }

      const setCookie = res.headers?.['set-cookie']
      if (setCookie) {
        const cookies = (
          Array.isArray(setCookie) ? setCookie : [setCookie]
        ).map(String)
        const uniqueId = cookies.find((c) => c.includes('unique_id='))
        if (uniqueId) {
          const match = uniqueId.match(/unique_id=([^;]+);/)
          if (match?.[1]) this.deviceId = match[1]
        }
      }

      if (!this.deviceId) {
        logger(
          'warn',
          'Twitch',
          'Could not extract unique device ID from cookies.'
        )
      }

      cm.set('twitch_client_id', this.clientId, 7 * 24 * 60 * 60 * 1000)
      if (this.deviceId) {
        cm.set('twitch_device_id', this.deviceId, 7 * 24 * 60 * 60 * 1000)
      }

      logger(
        'info',
        'Twitch',
        `Twitch source primed. Client ID: ${this.clientId}`
      )
      return true
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Twitch', `Failed to bootstrap Twitch source: ${message}`)
      return false
    }
  }

  private async _gqlRequest(
    payload: TwitchGraphQLOperation | TwitchGraphQLOperation[]
  ): Promise<TwitchGraphQLResponse | TwitchGraphQLResponse[]> {
    const headers: Record<string, string> = {
      'Client-ID': this.clientId,
      'Content-Type': 'application/json'
    }
    if (this.deviceId) headers['X-Device-ID'] = this.deviceId

    const res = await http1makeRequest(TWITCH_GQL_URL, {
      method: 'POST',
      headers,
      body: payload as unknown as Record<string, unknown>,
      disableBodyCompression: true
    })

    if (res.error || res.statusCode !== 200) {
      throw new Error(
        `Twitch GraphQL request failed: ${res.error || res.statusCode}`
      )
    }

    return res.body as TwitchGraphQLResponse | TwitchGraphQLResponse[]
  }

  public async resolve(url: string): Promise<SourceResult> {
    const clipsMatch = this.patterns[0]?.exec(url)
    if (clipsMatch?.[1]) {
      return await this._loadClip(clipsMatch[1], url)
    }

    const mainPattern = this.patterns[1]
    const match = mainPattern?.exec(url)
    if (!match) return { loadType: 'empty', data: {} }

    const [, clipSlug, vodId, channelName] = match

    if (clipSlug) return await this._loadClip(clipSlug, url)
    if (vodId) return await this._loadVod(vodId, url)
    if (channelName) return await this._loadChannel(channelName, url)

    return { loadType: 'empty', data: {} }
  }

  private async _fetchClipMetadata(
    slug: string
  ): Promise<TwitchClipNode | null> {
    const payload: TwitchGraphQLOperation = {
      operationName: 'ClipsView',
      query: `query ClipsView($slug: ID!) {
        clip(slug: $slug) {
          id
          slug
          title
          broadcaster {
            id
            displayName
            login
          }
          videoQualities {
            quality
            sourceURL
          }
          thumbnailURL
          durationSeconds
        }
      }`,
      variables: { slug }
    }

    const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
    return res.data?.clip || null
  }

  private async _loadClip(
    slug: string,
    originalUrl: string
  ): Promise<SourceResult> {
    try {
      const data = await this._fetchClipMetadata(slug)
      if (!data) {
        return {
          loadType: 'error',
          exception: { message: 'Clip not found.', severity: 'common' }
        }
      }

      const track = this._buildTrack({
        identifier: data.slug,
        uri: originalUrl,
        title: data.title || 'Twitch Clip',
        author: data.broadcaster?.displayName || 'Unknown',
        length: Math.floor(data.durationSeconds * 1000),
        isSeekable: true,
        isStream: false,
        artworkUrl: data.thumbnailURL
      })

      return { loadType: 'track', data: track }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _fetchVodMetadata(
    vodId: string
  ): Promise<TwitchVodNode | null> {
    const payload: TwitchGraphQLOperation = {
      operationName: 'VideoMetadata',
      variables: { videoID: vodId, channelLogin: '' },
      extensions: {
        persistedQuery: {
          version: 1,
          sha256Hash:
            '226edb3e692509f727fd56821f5653c05740242c82b0388883e0c0e75dcbf687'
        }
      }
    }

    const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
    return res.data?.video || null
  }

  private async _loadVod(
    vodId: string,
    originalUrl: string
  ): Promise<SourceResult> {
    try {
      const data = await this._fetchVodMetadata(vodId)
      if (!data) {
        return {
          loadType: 'error',
          exception: { message: 'VOD not found.', severity: 'common' }
        }
      }

      const artworkUrl = data.previewThumbnailURL
        ?.replace('{width}', '640')
        .replace('{height}', '360')

      const track = this._buildTrack({
        identifier: vodId,
        uri: originalUrl,
        title: data.title || 'Twitch VOD',
        author: data.owner?.displayName || 'Unknown',
        length: Math.floor(data.lengthSeconds * 1000),
        isSeekable: true,
        isStream: false,
        artworkUrl
      })

      return { loadType: 'track', data: track }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  private async _loadChannel(
    channelName: string,
    originalUrl: string
  ): Promise<SourceResult> {
    try {
      const payload: TwitchGraphQLOperation = {
        operationName: 'StreamMetadata',
        variables: { channelLogin: channelName.toLowerCase() },
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash:
              '1c719a40e481453e5c48d9bb585d971b8b372f8ebb105b17076722264dfa5b3e'
          }
        }
      }

      const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
      const stream = res.data?.user?.stream

      if (stream?.type !== 'live') {
        return {
          loadType: 'error',
          exception: {
            message: 'Channel is not currently live.',
            severity: 'common'
          }
        }
      }

      const track = this._buildTrack({
        identifier: channelName.toLowerCase(),
        uri: originalUrl,
        title: res.data?.user?.lastBroadcast?.title || 'Twitch Live Stream',
        author: channelName,
        length: 0,
        isSeekable: false,
        isStream: true,
        artworkUrl: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${channelName.toLowerCase()}-640x360.jpg`
      })

      return { loadType: 'track', data: track }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { loadType: 'error', exception: { message, severity: 'fault' } }
    }
  }

  public async getTrackUrl(
    track: TrackInfo,
    _itag?: number,
    _isRecovering?: boolean
  ): Promise<TrackUrlResult> {
    const clipsMatch = this.patterns[0]?.exec(track.uri)
    if (clipsMatch?.[1]) {
      return await this._getClipStreamUrl(clipsMatch[1])
    }

    const mainPattern = this.patterns[1]
    const match = mainPattern?.exec(track.uri)
    if (!match) {
      throw new Error('Invalid Twitch URI provided.')
    }

    const [, clipSlug, vodId, channelName] = match

    if (clipSlug) return await this._getClipStreamUrl(clipSlug)
    if (vodId) return await this._getVodStreamUrl(vodId)
    if (channelName) return await this._getLiveStreamUrl(channelName)

    throw new Error('Could not identify Twitch resource type.')
  }

  private async _fetchLiveAccessToken(
    channel: string
  ): Promise<TwitchPlaybackAccessToken | null> {
    const payload: TwitchGraphQLOperation = {
      operationName: 'PlaybackAccessToken',
      query: `query PlaybackAccessToken($login: String!, $playerType: String!, $platform: String!) {
        streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) {
          value
          signature
          authorization {
            isForbidden
            forbiddenReasonCode
          }
        }
      }`,
      variables: {
        login: channel.toLowerCase(),
        playerType: 'site',
        platform: 'web'
      }
    }

    const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
    return res.data?.streamPlaybackAccessToken || null
  }

  private async _getLiveStreamUrl(
    channelName: string
  ): Promise<TrackUrlResult> {
    const token = await this._fetchLiveAccessToken(channelName)
    if (!token) {
      throw new Error('Failed to obtain live playback access token.')
    }

    const params = new URLSearchParams({
      player_type: 'site',
      token: token.value,
      sig: token.signature,
      allow_source: 'true',
      allow_audio_only: 'true'
    })

    const hlsUrl = `${TWITCH_USHER_URL}/api/channel/hls/${channelName.toLowerCase()}.m3u8?${params.toString()}`
    const res = await http1makeRequest(hlsUrl)

    if (res.error || res.statusCode !== 200 || typeof res.body !== 'string') {
      throw new Error(
        `Failed to fetch HLS master playlist: ${res.error || res.statusCode}`
      )
    }

    const stream = this._parseM3U8(res.body)
    if (!stream) {
      throw new Error('No compatible variants found in HLS playlist.')
    }

    return {
      url: stream.url,
      protocol: 'hls',
      format: 'mpegts'
    }
  }

  private async _fetchClipAccessToken(
    slug: string
  ): Promise<TwitchPlaybackAccessToken | null> {
    const payload: TwitchGraphQLOperation = {
      operationName: 'ClipAccessToken',
      query: `query ClipAccessToken($slug: ID!, $params: PlaybackAccessTokenParams!) {
        clip(slug: $slug) {
          playbackAccessToken(params: $params) {
            value
            signature
          }
        }
      }`,
      variables: {
        slug,
        params: {
          platform: 'web',
          playerBackend: 'mediaplayer',
          playerType: 'embed'
        }
      }
    }

    const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
    return res.data?.clip?.playbackAccessToken || null
  }

  private async _getClipStreamUrl(slug: string): Promise<TrackUrlResult> {
    const meta = await this._fetchClipMetadata(slug)
    if (!meta?.videoQualities?.length) {
      throw new Error('Clip metadata lookup failed.')
    }

    const best = meta.videoQualities.sort(
      (a, b) => Number.parseInt(b.quality, 10) - Number.parseInt(a.quality, 10)
    )[0]

    if (!best) throw new Error('No playable qualities identified for clip.')

    const token = await this._fetchClipAccessToken(slug)
    if (!token) throw new Error('Failed to obtain clip playback access token.')

    const params = new URLSearchParams({
      token: token.value,
      sig: token.signature
    })

    return {
      url: `${best.sourceURL}?${params.toString()}`,
      protocol: 'https',
      format: 'mp4'
    }
  }

  private async _fetchVodAccessToken(
    vodId: string
  ): Promise<TwitchPlaybackAccessToken | null> {
    const payload: TwitchGraphQLOperation = {
      operationName: 'PlaybackAccessToken',
      query: `query PlaybackAccessToken($vodID: ID!, $playerType: String!, $platform: String!) {
        videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) {
          value
          signature
        }
      }`,
      variables: {
        vodID: vodId,
        playerType: 'site',
        platform: 'web'
      }
    }

    const res = (await this._gqlRequest(payload)) as TwitchGraphQLResponse
    return res.data?.videoPlaybackAccessToken || null
  }

  private async _getVodStreamUrl(vodId: string): Promise<TrackUrlResult> {
    const token = await this._fetchVodAccessToken(vodId)
    if (!token) throw new Error('Failed to obtain VOD playback access token.')

    const params = new URLSearchParams({
      player_type: 'html5',
      token: token.value,
      sig: token.signature,
      allow_source: 'true',
      allow_audio_only: 'true'
    })

    const vodUrl = `${TWITCH_USHER_URL}/vod/${vodId}.m3u8?${params.toString()}`
    return {
      url: vodUrl,
      protocol: 'hls',
      format: 'mpegts'
    }
  }

  private _parseM3U8(data: string): { url: string } | null {
    const lines = data.split('\n')

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (
        line?.includes('VIDEO="audio_only"') ||
        line?.includes('NAME="audio_only"')
      ) {
        const nextUrl = lines[i + 1]?.trim()
        if (nextUrl && !nextUrl.startsWith('#')) {
          return { url: nextUrl }
        }
      }
    }

    let bestBandwidth = 0
    let bestUrl: string | null = null

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (line?.startsWith('#EXT-X-STREAM-INF:')) {
        const match = line.match(/BANDWIDTH=(\d+)/)
        const bwStr = match?.[1]
        if (bwStr) {
          const bw = Number.parseInt(bwStr, 10)
          if (bw > bestBandwidth) {
            bestBandwidth = bw
            const nextUrl = lines[i + 1]?.trim()
            if (nextUrl && !nextUrl.startsWith('#')) {
              bestUrl = nextUrl
            }
          }
        }
      }
    }

    if (bestUrl) return { url: bestUrl }

    for (const line of lines) {
      if (line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO')) {
        const match = line.match(/URI="([^"]+)"/)
        if (match?.[1]) return { url: match[1] }
      }
    }

    return null
  }

  public async loadStream(
    _track: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: Record<string, unknown>
  ): Promise<TrackStreamResult> {
    if (protocol === 'hls') {
      const localAddress = this.nodelink.routePlanner?.getIP
        ? this.nodelink.routePlanner.getIP()
        : undefined
      const stream = new HLSHandler(url, {
        type: 'mpegts',
        localAddress: localAddress || undefined,
        startTime: (additionalData?.startTime as number) || 0
      })

      return { stream, type: 'mpegts' }
    }

    const res = await http1makeRequest(url, {
      method: 'GET',
      streamOnly: true
    })

    if (res.error || res.statusCode !== 200 || !res.stream) {
      throw new Error(
        `Direct stream fetch failed: ${res.error || res.statusCode}`
      )
    }

    const passthrough = new PassThrough()
    const source = res.stream as Readable

    source.on('data', (chunk: Buffer) => {
      if (!passthrough.write(chunk)) source.pause()
    })

    passthrough.on('drain', () => {
      source.resume()
    })

    source.on('end', () => {
      if (!passthrough.writableEnded) {
        passthrough.emit('finishBuffering')
        passthrough.end()
      }
    })

    source.on('error', (err) => {
      logger('error', 'Twitch', `Underlying stream error: ${err.message}`)
      if (!passthrough.destroyed) passthrough.destroy(err)
    })

    const contentTypeRaw = res.headers?.['content-type']
    const contentType = Array.isArray(contentTypeRaw)
      ? contentTypeRaw[0]
      : typeof contentTypeRaw === 'string'
        ? contentTypeRaw
        : 'video/mp4'

    return { stream: passthrough, type: contentType || 'video/mp4' }
  }

  public async search(_query: string): Promise<SourceResult> {
    return {
      loadType: 'error',
      exception: {
        message: 'Twitch source does not support catalog search.',
        severity: 'common'
      }
    }
  }

  public async executeVariant(
    variant: SourceTestVariant,
    track: TrackInfo,
    streamSpec?: SourceTestStreamSpec
  ): Promise<SourceTestVariantResult> {
    let urlData: TrackUrlResult
    try {
      urlData = await this.getTrackUrl(track)
    } catch (err) {
      return {
        variant: variant.id,
        resolved: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to resolve track streaming URL'
      }
    }

    if (!urlData.url) {
      return {
        variant: variant.id,
        resolved: false,
        error: 'Failed to resolve track streaming URL'
      }
    }

    const isHls = urlData.protocol === 'hls'
    const container = isHls ? 'mpegts' : 'mp4'
    const codec = 'aac'

    if (!streamSpec?.required) {
      return {
        variant: variant.id,
        resolved: true,
        track: urlData.newTrack?.info || track,
        container,
        codec
      }
    }

    let streamResult: TrackStreamResult
    try {
      streamResult = await this.loadStream(
        track,
        urlData.url,
        urlData.protocol,
        urlData.additionalData
      )
    } catch (err) {
      return {
        variant: variant.id,
        resolved: true,
        error:
          err instanceof Error ? err.message : 'Failed to load audio stream'
      }
    }

    if (!streamResult.stream) {
      return {
        variant: variant.id,
        resolved: true,
        error: 'Failed to load audio stream'
      }
    }

    return {
      variant: variant.id,
      resolved: true,
      track: urlData.newTrack?.info || track,
      stream: streamResult.stream,
      container,
      codec,
      httpStatus: 200
    }
  }

  private _buildTrack(partial: {
    identifier: string
    uri: string
    title: string
    author: string
    length: number
    isSeekable: boolean
    isStream: boolean
    artworkUrl?: string
  }): TrackData {
    const info: TrackInfo = {
      identifier: partial.identifier,
      isSeekable: partial.isSeekable,
      author: partial.author,
      length: partial.length,
      isStream: partial.isStream,
      position: 0,
      title: partial.title,
      uri: partial.uri,
      artworkUrl: partial.artworkUrl || null,
      isrc: null,
      sourceName: 'twitch'
    }

    return {
      encoded: encodeTrack({ ...info, details: [] }),
      info,
      pluginInfo: {}
    }
  }
}
