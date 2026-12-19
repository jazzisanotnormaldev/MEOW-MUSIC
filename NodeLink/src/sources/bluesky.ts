import { PassThrough } from 'node:stream'
import HLSHandler from '../playback/hls/HLSHandler.ts'
import { parse as parsePlaylist } from '../playback/hls/PlaylistParser.ts'
import type {
  SourceInstance,
  SourceResult,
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
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger, makeRequest } from '../utils.ts'

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface BlueskySourceConfig {
  maxSearchResults?: number
}

interface BlueskyServiceEntry {
  type?: string

  serviceEndpoint?: string
}

interface BlueskyDidDocument {
  service?: BlueskyServiceEntry[]
}

interface BlueskyVideoReference {
  ref?: {
    $link?: string
  }
}

interface BlueskyMediaEmbed {
  playlist?: string

  cid?: string

  thumbnail?: string

  video?: BlueskyVideoReference
}

interface BlueskyEmbed {
  media?: BlueskyMediaEmbed

  playlist?: string

  cid?: string

  thumbnail?: string

  video?: BlueskyVideoReference
}

interface BlueskyAuthor {
  did?: string

  handle?: string

  displayName?: string

  avatar?: string
}

interface BlueskyPost {
  uri?: string

  author?: BlueskyAuthor

  embed?: BlueskyEmbed

  record?: {
    text?: string
  }

  value?: {
    text?: string
  }
}

interface BlueskySearchResponse {
  posts?: BlueskyPost[]
}

interface BlueskyThreadResponse {
  thread?: {
    post?: BlueskyPost
  }
}

interface BlueskyAdditionalData {
  startTime?: number
}

interface BlueskyTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface BlueskyTrackData {
  encoded: string

  info: BlueskyTrackInfo

  pluginInfo: Record<string, unknown>
}

export default class BlueskySource
  implements SourceInstance, SourceVariantHandler
{
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'bluesky.post.stream',
      name: 'Bluesky post HLS video stream playback',
      input: {
        type: 'resolve',
        value:
          'https://bsky.app/profile/blueroseemperor.bsky.social/post/3mzt4a5cnm224'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'september and october'
          },
          author: {
            op: 'matches',
            value: 'Blue'
          },
          sourceName: {
            op: 'equals',
            value: 'bluesky'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 100000,
          validFormats: [
            { container: 'mpegts', codec: 'aac' },
            { container: 'mov,mp4,m4a,3gp,3g2,mj2', codec: 'aac' }
          ],
          decodeToEnd: true
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'bluesky.post.did',
      name: 'Bluesky post resolution using author DID in URL',
      input: {
        type: 'resolve',
        value:
          'https://bsky.app/profile/did:plc:fsb2zuleovwteqhsqgb3tzmc/post/3mzt4a5cnm224'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'september and october'
          },
          sourceName: {
            op: 'equals',
            value: 'bluesky'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'bluesky.post.at_uri',
      name: 'Bluesky post resolution using AT URI protocol scheme',
      input: {
        type: 'resolve',
        value:
          'at://blueroseemperor.bsky.social/app.bsky.feed.post/3mzt4a5cnm224'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'september and october'
          },
          sourceName: {
            op: 'equals',
            value: 'bluesky'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'bluesky.post.main_dev',
      name: 'Bluesky post resolution on main.bsky.dev hostname',
      input: {
        type: 'resolve',
        value:
          'https://main.bsky.dev/profile/blueroseemperor.bsky.social/post/3mzt4a5cnm224'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'september and october'
          },
          sourceName: {
            op: 'equals',
            value: 'bluesky'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'bluesky.search',
      name: 'Bluesky keyword search for playable video post',
      input: {
        type: 'search',
        value: 'look at this cool ass video though',
        searchType: 'bksearch'
      },
      expect: {
        result: {
          type: 'search'
        },
        collection: {
          minItems: 1
        },
        metadata: {
          sourceName: {
            op: 'equals',
            value: 'bluesky'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    }
  ]
  public readonly nodelink: WorkerNodeLink

  public readonly config: BlueskySourceConfig

  public readonly searchTerms: string[]

  public readonly patterns: RegExp[]

  public constructor(nodelink: WorkerNodeLink) {
    const options = nodelink.options
    this.nodelink = nodelink
    this.config = {
      maxSearchResults:
        (options.sources?.bluesky as { maxSearchResults?: number })
          ?.maxSearchResults ?? options.search?.maxResults
    }
    this.searchTerms = ['bksearch']
    this.patterns = [
      /^https?:\/\/(?:www\.)?(?:bsky\.app|main\.bsky\.dev)\/profile\/(?<handle>[\w.:%-]+)\/post\/(?<id>\w+)/,
      /^at:\/\/(?<handle>[\w.:%-]+)\/app\.bsky\.feed\.post\/(?<id>\w+)/
    ]
    this.streamCapabilities = {
      heavyByDefault: true,
      protocols: ['hls', 'https'],
      formats: ['mpegts', 'mp4'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private isObjectRecord(
    value: HttpRequestResult['body']
  ): value is JsonRecord {
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !Buffer.isBuffer(value)
    )
  }

  private getDidDocument(
    value: HttpRequestResult['body']
  ): BlueskyDidDocument | null {
    if (!this.isObjectRecord(value)) {
      return null
    }

    const payload = value as { service?: JsonValue }
    if (payload.service !== undefined && !Array.isArray(payload.service)) {
      return null
    }

    return {
      service:
        (payload.service as BlueskyServiceEntry[] | undefined) ?? undefined
    }
  }

  private getSearchResponse(
    value: HttpRequestResult['body']
  ): BlueskySearchResponse | null {
    if (!this.isObjectRecord(value)) {
      return null
    }

    const payload = value as { posts?: JsonValue }
    if (payload.posts !== undefined && !Array.isArray(payload.posts)) {
      return null
    }

    return {
      posts: (payload.posts as BlueskyPost[] | undefined) ?? undefined
    }
  }

  private getThreadResponse(
    value: HttpRequestResult['body']
  ): BlueskyThreadResponse | null {
    if (!this.isObjectRecord(value)) {
      return null
    }

    return value as BlueskyThreadResponse
  }

  private parsePostReference(
    url: string
  ): { handle: string; id: string } | null {
    for (const pattern of this.patterns) {
      const match = pattern.exec(url)
      const groups = match?.groups as
        | { handle?: string; id?: string }
        | undefined
      const handle = groups?.handle
      const id = groups?.id

      if (typeof handle === 'string' && typeof id === 'string') {
        return { handle, id }
      }
    }

    return null
  }

  private getPlayableEmbed(post: BlueskyPost): BlueskyMediaEmbed | null {
    const embed = post.embed?.media ?? post.embed
    if (!embed) {
      return null
    }

    return {
      playlist: embed.playlist,
      cid: embed.cid,
      thumbnail: embed.thumbnail,
      video: embed.video
    }
  }

  private isTrackData(
    track: BlueskyTrackData | null
  ): track is BlueskyTrackData {
    return track !== null
  }

  private async getServiceEndpoint(did: string): Promise<string> {
    const didUrl = did.startsWith('did:web:')
      ? `https://${did.slice(8)}/.well-known/did.json`
      : `https://plc.directory/${did}`

    const response = await makeRequest(didUrl, { method: 'GET' })
    const document = this.getDidDocument(response.body)
    if (response.error || !document?.service) {
      return 'https://bsky.social'
    }

    const pds = document.service.find(
      (entry) => entry.type === 'AtprotoPersonalDataServer'
    )

    return pds?.serviceEndpoint || 'https://bsky.social'
  }

  private async getDuration(playlistUrl: string): Promise<number> {
    try {
      const response = await makeRequest(playlistUrl, { method: 'GET' })
      if (
        response.error ||
        response.statusCode !== 200 ||
        typeof response.body !== 'string'
      ) {
        return 0
      }

      const parsed = parsePlaylist(response.body, playlistUrl)
      if (parsed.isMaster) {
        const firstVariant = parsed.variants[0]
        return firstVariant ? this.getDuration(firstVariant.url) : 0
      }

      let durationSeconds = 0
      for (const segment of parsed.segments) {
        durationSeconds += segment.duration
      }

      return Math.round(durationSeconds * 1000)
    } catch {
      return 0
    }
  }

  private buildThreadUrl(handle: string, id: string): string {
    return `https://api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=at://${handle}/app.bsky.feed.post/${id}&depth=0`
  }

  private async buildTrack(
    post: BlueskyPost
  ): Promise<BlueskyTrackData | null> {
    const embed = this.getPlayableEmbed(post)
    if (!embed) {
      return null
    }

    const videoCid = embed.cid ?? embed.video?.ref?.$link ?? null
    const playlistUrl = embed.playlist
    if (!playlistUrl && !videoCid) {
      return null
    }

    const handle = post.author?.handle
    const id = post.uri?.split('/').pop()
    if (!handle || !id) {
      return null
    }

    const rawTitle = post.record?.text ?? post.value?.text ?? 'Bluesky Media'
    const title = rawTitle.split('\n')[0]?.slice(0, 72) || 'Bluesky Media'
    const author = post.author?.displayName || handle
    const length = playlistUrl ? await this.getDuration(playlistUrl) : 0

    const trackInfo: BlueskyTrackInfo = {
      identifier: id,
      isSeekable: true,
      author,
      length,
      isStream: false,
      position: 0,
      title,
      uri: `https://bsky.app/profile/${handle}/post/${id}`,
      artworkUrl: embed.thumbnail ?? post.author?.avatar ?? null,
      isrc: null,
      sourceName: 'bluesky',
      details: []
    }

    return {
      encoded: encodeTrack(trackInfo),
      info: trackInfo,
      pluginInfo: {} as Record<string, unknown>
    }
  }

  public async setup(): Promise<boolean> {
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    logger('debug', 'Bluesky', `Searching for: ${query}`)

    const searchUrl =
      `https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(query)}` +
      `&limit=${this.config.maxSearchResults ?? 10}`
    const response = await makeRequest(searchUrl, { method: 'GET' })
    const searchResponse = this.getSearchResponse(response.body)
    if (response.error || !searchResponse?.posts) {
      return { loadType: 'empty', data: {} }
    }

    const tracks = (
      await Promise.all(
        searchResponse.posts.map((post) => this.buildTrack(post))
      )
    ).filter((track) => this.isTrackData(track))

    return tracks.length > 0
      ? { loadType: 'search', data: tracks }
      : { loadType: 'empty', data: {} }
  }

  public async resolve(url: string): Promise<SourceResult> {
    const reference = this.parsePostReference(url)
    if (!reference) {
      return { loadType: 'empty', data: {} }
    }

    logger(
      'debug',
      'Bluesky',
      `Resolving post: ${reference.id} by ${reference.handle}`
    )

    const response = await makeRequest(
      this.buildThreadUrl(reference.handle, reference.id),
      { method: 'GET' }
    )
    const threadResponse = this.getThreadResponse(response.body)
    const post = threadResponse?.thread?.post
    if (response.error || !post) {
      return { loadType: 'empty', data: {} }
    }

    const track = await this.buildTrack(post)
    return track
      ? { loadType: 'track', data: track }
      : { loadType: 'empty', data: {} }
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    const reference = this.parsePostReference(decodedTrack.uri)
    if (!reference) {
      return {
        exception: {
          message: 'Invalid Bluesky track URI',
          severity: 'common'
        }
      }
    }

    const response = await makeRequest(
      this.buildThreadUrl(reference.handle, reference.id),
      { method: 'GET' }
    )
    const threadResponse = this.getThreadResponse(response.body)
    const post = threadResponse?.thread?.post

    if (response.error || !post) {
      return {
        exception: {
          message: 'Failed to fetch Bluesky post for streaming',
          severity: 'fault'
        }
      }
    }

    const embed = this.getPlayableEmbed(post)
    if (!embed) {
      return {
        exception: {
          message: 'No media found in Bluesky post',
          severity: 'common'
        }
      }
    }

    if (embed.playlist) {
      return {
        url: embed.playlist,
        protocol: 'hls',
        format: 'mpegts'
      }
    }

    const videoCid = embed.cid ?? embed.video?.ref?.$link ?? null
    if (videoCid && post.author?.did) {
      const endpoint = await this.getServiceEndpoint(post.author.did)
      return {
        url: `${endpoint}/xrpc/com.atproto.sync.getBlob?did=${post.author.did}&cid=${videoCid}`,
        protocol: 'https',
        format: 'mp4'
      }
    }

    return {
      exception: {
        message:
          'This Bluesky post does not contain a direct video or audio stream.',
        severity: 'common'
      }
    }
  }

  public async loadStream(
    decodedTrack: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: BlueskyAdditionalData
  ): Promise<TrackStreamResult> {
    logger(
      'debug',
      'Bluesky',
      `Loading stream for ${decodedTrack.identifier} via ${protocol}`
    )

    if (protocol === 'hls') {
      const stream = new HLSHandler(url, {
        startTime: additionalData?.startTime,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36'
        }
      })

      return { stream, type: 'mpegts' }
    }

    const response = await http1makeRequest(url, {
      method: 'GET',
      streamOnly: true,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36'
      }
    })

    if (response.error || !response.stream) {
      return {
        exception: {
          message: `Failed to load Bluesky stream: ${
            response.error || 'No stream object returned.'
          }`,
          severity: 'fault'
        }
      }
    }

    if (response.statusCode !== 200) {
      return {
        exception: {
          message: `Failed to load Bluesky stream: status ${response.statusCode}`,
          severity: 'fault'
        }
      }
    }

    const upstream = response.stream
    const stream = new PassThrough()

    upstream.on('data', (chunk: Buffer) => {
      if (!stream.write(chunk)) {
        upstream.pause()
      }
    })

    stream.on('drain', () => {
      if (!stream.destroyed) {
        upstream.resume()
      }
    })

    upstream.on('end', () => {
      if (!stream.writableEnded) {
        stream.emit('finishBuffering')
        stream.end()
      }
    })

    upstream.on('error', (error: Error) => {
      logger('error', 'Bluesky', `Upstream stream error: ${error.message}`)
      if (!stream.destroyed) {
        stream.destroy(error)
      }
    })

    return { stream, type: 'mp4' }
  }

  public async executeVariant(
    variant: SourceTestVariant,
    track: TrackInfo,
    streamSpec?: SourceTestStreamSpec
  ): Promise<SourceTestVariantResult> {
    const urlData = await this.getTrackUrl(track)
    if (!urlData || 'exception' in urlData || !urlData.url) {
      const errorMsg =
        urlData && 'exception' in urlData && urlData.exception?.message
          ? urlData.exception.message
          : 'Failed to resolve track streaming URL'
      return {
        variant: variant.id,
        resolved: false,
        error: errorMsg
      }
    }

    const container =
      typeof urlData.format === 'string' ? urlData.format : 'mpegts'
    const codec = 'aac'

    if (!streamSpec?.required) {
      return {
        variant: variant.id,
        resolved: true,
        track,
        container,
        codec
      }
    }

    const streamResult = await this.loadStream(
      track,
      urlData.url,
      urlData.protocol
    )
    if (!('stream' in streamResult) || !streamResult.stream) {
      const errorMsg =
        'exception' in streamResult && streamResult.exception?.message
          ? streamResult.exception.message
          : 'Failed to load audio stream'
      return {
        variant: variant.id,
        resolved: true,
        error: errorMsg
      }
    }

    return {
      variant: variant.id,
      resolved: true,
      track,
      stream: streamResult.stream,
      container,
      codec,
      httpStatus: 200
    }
  }
}
