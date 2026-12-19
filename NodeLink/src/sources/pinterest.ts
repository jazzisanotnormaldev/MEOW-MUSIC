import { PassThrough } from 'node:stream'
import HLSHandler from '../playback/hls/HLSHandler.ts'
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
import type { TrackEncodeInput } from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

interface JsonRecord {
  [key: string]:
    | JsonRecord
    | JsonRecord[]
    | string
    | number
    | boolean
    | null
    | undefined
}

interface PinterestVideoFormat {
  url?: string

  duration?: number
}

interface PinterestVideoList {
  V_720P?: PinterestVideoFormat

  V_540P?: PinterestVideoFormat

  V_360P?: PinterestVideoFormat

  [key: string]: PinterestVideoFormat | undefined
}

interface PinterestStoryBlock {
  video?: {
    video_list?: PinterestVideoList
  }
}

interface PinterestImages {
  orig?: {
    url?: string
  }

  [key: string]: { url?: string } | undefined
}

interface PinterestPinData {
  videos?: {
    video_list?: PinterestVideoList
  }

  story_pin_data?: {
    pages?: Array<{
      blocks?: PinterestStoryBlock[]
    }>
  }

  images?: PinterestImages

  closeup_attribution?: {
    full_name?: string
  }

  pinner?: {
    full_name?: string
  }

  title?: string

  grid_title?: string
}

interface PinterestApiResponse {
  resource_response?: {
    data?: PinterestPinData
  }
}

interface PinterestTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: string | null
}

export default class PinterestSource
  implements SourceInstance, SourceVariantHandler
{
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'pinterest.pin.stream',
      name: 'Pinterest direct video stream playback',
      input: {
        type: 'resolve',
        value: 'https://www.pinterest.com/pin/664281013778109217/'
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
            value: 'Origami'
          },
          author: {
            op: 'matches',
            value: 'Thandie Sibanda'
          },
          sourceName: {
            op: 'equals',
            value: 'pinterest'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 100000,
          validFormats: [{ container: 'mp4', codec: 'aac' }],
          decodeToEnd: true
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'pinterest.pin.short_domain',
      name: 'Pinterest pin resolution without www prefix',
      input: {
        type: 'resolve',
        value: 'https://pinterest.com/pin/664281013778109217/'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'Origami'
          },
          sourceName: {
            op: 'equals',
            value: 'pinterest'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'pinterest.pin.slug_prefix',
      name: 'Pinterest pin resolution with title slug prefix in path',
      input: {
        type: 'resolve',
        value: 'https://www.pinterest.com/pin/origami--664281013778109217/'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'Origami'
          },
          sourceName: {
            op: 'equals',
            value: 'pinterest'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'pinterest.pin.localized_subdomain',
      name: 'Pinterest pin resolution on localized subdomain',
      input: {
        type: 'resolve',
        value: 'https://br.pinterest.com/pin/664281013778109217/'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          title: {
            op: 'matches',
            value: 'Origami'
          },
          sourceName: {
            op: 'equals',
            value: 'pinterest'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    },
    {
      id: 'pinterest.story_pin',
      name: 'Pinterest story pin resolution with embedded video block',
      input: {
        type: 'resolve',
        value: 'https://www.pinterest.com/pin/1084663891475263837/'
      },
      expect: {
        result: {
          type: 'track'
        },
        metadata: {
          author: {
            op: 'matches',
            value: 'CoolCrazyGadgets'
          },
          sourceName: {
            op: 'equals',
            value: 'pinterest'
          }
        }
      },
      forbid: {
        resultTypes: ['empty', 'error']
      }
    }
  ]
  public readonly nodelink: WorkerNodeLink

  public readonly config: WorkerNodeLink['options']

  public readonly patterns: RegExp[]

  public readonly priority: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = nodelink.options
    this.patterns = [
      /https?:\/\/(?:[^/]+\.)?pinterest\.(?:com|fr|de|ch|jp|cl|ca|it|co\.uk|nz|ru|com\.au|at|pt|co\.kr|es|com\.mx|dk|ph|th|com\.uy|co|nl|info|kr|ie|vn|com\.vn|ec|mx|in|pe|co\.at|hu|co\.in|co\.nz|id|com\.ec|com\.py|tw|be|uk|com\.bo|com\.pe)\/pin\/(?:[\w-]+--)?(\d+)/i
    ]
    this.priority = 100
    this.streamCapabilities = {
      protocols: ['https', 'hls'],
      formats: ['mp4', 'm3u8'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private isObjectRecord(value: JsonRecord[string]): value is JsonRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  private buildPinResourceUrl(videoId: string): string {
    return `https://www.pinterest.com/resource/PinResource/get/?data=${encodeURIComponent(
      JSON.stringify({
        options: {
          field_set_key: 'unauth_react_main_pin',
          id: videoId
        }
      })
    )}`
  }

  private getVideoId(url: string): string | null {
    const pattern = this.patterns[0]
    if (!pattern) {
      return null
    }

    const match = url.match(pattern)
    return match?.[1] ?? null
  }

  private getPinterestApiResponse(
    value: JsonRecord[string]
  ): PinterestApiResponse | null {
    if (!this.isObjectRecord(value)) {
      return null
    }

    const payload = value as {
      resource_response?: JsonRecord[string]
    }
    const resourceResponse = payload.resource_response
    if (!this.isObjectRecord(resourceResponse)) {
      return null
    }

    const data = (resourceResponse as { data?: JsonRecord[string] }).data
    if (!this.isObjectRecord(data)) {
      return null
    }

    const parsedData = this.getPinData(data)
    if (!parsedData) {
      return null
    }

    return {
      resource_response: {
        data: parsedData
      }
    }
  }

  private getPinData(value: JsonRecord[string]): PinterestPinData | null {
    if (!this.isObjectRecord(value)) {
      return null
    }

    return value as PinterestPinData
  }

  private getVideoList(data: PinterestPinData): PinterestVideoList | null {
    if (data.videos?.video_list) {
      return data.videos.video_list
    }

    const blocks = data.story_pin_data?.pages?.[0]?.blocks
    if (!Array.isArray(blocks)) {
      return null
    }

    for (const block of blocks) {
      if (block.video?.video_list) {
        return block.video.video_list
      }
    }

    return null
  }

  private getPreferredFormat(
    videoList: PinterestVideoList | null
  ): PinterestVideoFormat | null {
    if (!videoList) {
      return null
    }

    return (
      videoList.V_720P ??
      videoList.V_540P ??
      videoList.V_360P ??
      Object.values(videoList)[0] ??
      null
    )
  }

  private getPlayableFormat(
    videoList: PinterestVideoList | null
  ): PinterestVideoFormat | null {
    if (!videoList) {
      return null
    }

    if (videoList.V_720P?.url) return videoList.V_720P
    if (videoList.V_540P?.url) return videoList.V_540P
    if (videoList.V_360P?.url) return videoList.V_360P

    for (const format of Object.values(videoList)) {
      if (format?.url?.includes('.mp4') || format?.url?.includes('.m3u8')) {
        return format
      }
    }

    return null
  }

  private getArtworkUrl(images: PinterestImages | undefined): string | null {
    if (typeof images?.orig?.url === 'string' && images.orig.url.length > 0) {
      return images.orig.url
    }

    if (!images) {
      return null
    }

    for (const image of Object.values(images)) {
      if (typeof image?.url === 'string' && image.url.length > 0) {
        return image.url
      }
    }

    return null
  }

  private createTrackInfo(
    videoId: string,
    data: PinterestPinData,
    format: PinterestVideoFormat
  ): PinterestTrackInfo {
    return {
      identifier: videoId,
      isSeekable: true,
      author:
        data.closeup_attribution?.full_name ??
        data.pinner?.full_name ??
        'Unknown Artist',
      length:
        typeof format.duration === 'number' && Number.isFinite(format.duration)
          ? Math.round(format.duration)
          : 0,
      isStream: false,
      position: 0,
      title: data.title ?? data.grid_title ?? 'Pinterest Video',
      uri: `https://www.pinterest.com/pin/${videoId}/`,
      artworkUrl: this.getArtworkUrl(data.images),
      isrc: null,
      sourceName: 'pinterest',
      details: []
    }
  }

  private async fetchPinData(
    videoId: string
  ): Promise<PinterestPinData | null> {
    const response = await http1makeRequest(this.buildPinResourceUrl(videoId), {
      headers: {
        'X-Pinterest-PWS-Handler': 'www/[username].js'
      }
    })

    if (response.statusCode !== 200) {
      return null
    }

    return (
      this.getPinterestApiResponse(response.body as JsonRecord[string])
        ?.resource_response?.data ?? null
    )
  }

  public async setup(): Promise<boolean> {
    return true
  }

  public async resolve(url: string): Promise<SourceResult> {
    const videoId = this.getVideoId(url)
    if (videoId === null) {
      return { loadType: 'empty', data: {} }
    }

    try {
      const data = await this.fetchPinData(videoId)
      if (!data) {
        return { loadType: 'empty', data: {} }
      }

      const bestFormat = this.getPreferredFormat(this.getVideoList(data))
      if (!bestFormat) {
        return { loadType: 'empty', data: {} }
      }

      const trackInfo = this.createTrackInfo(videoId, data, bestFormat)

      return {
        loadType: 'track',
        data: {
          encoded: encodeTrack(trackInfo),
          info: trackInfo,
          pluginInfo: {} as Record<string, unknown>
        }
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Pinterest resolution failed.'
      logger('error', 'Pinterest', `Resolution failed: ${message}`)
      return {
        loadType: 'error',
        exception: { message, severity: 'fault' }
      }
    }
  }

  public async getTrackUrl(decodedTrack: TrackInfo): Promise<TrackUrlResult> {
    const videoId = decodedTrack.identifier

    try {
      const data = await this.fetchPinData(videoId)
      if (!data) {
        throw new Error('Failed to fetch Pinterest video URL')
      }

      const format = this.getPlayableFormat(this.getVideoList(data))
      if (!format?.url) {
        throw new Error('No playable format found for Pinterest video')
      }

      const isHls = format.url.includes('.m3u8')
      return {
        url: format.url,
        protocol: isHls ? 'hls' : 'http',
        format: 'mp4'
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to get track URL.'
      logger('error', 'Pinterest', `Failed to get track URL: ${message}`)
      throw error
    }
  }

  public async loadStream(
    _decodedTrack: TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: Record<string, unknown>
  ): Promise<TrackStreamResult> {
    try {
      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
        Accept: '*/*'
      }

      if (protocol === 'hls' || url.includes('.m3u8')) {
        return {
          stream: new HLSHandler(url, {
            type: 'fmp4',
            strategy: 'segmented',
            headers,
            localAddress: this.nodelink.routePlanner?.getIP?.() ?? null,
            startTime:
              typeof additionalData?.startTime === 'number'
                ? additionalData.startTime
                : 0
          }),
          type: 'mp4'
        }
      }

      const response = await http1makeRequest(url, {
        method: 'GET',
        streamOnly: true,
        headers
      })

      if (response.error || !response.stream) {
        return {
          exception: {
            message:
              typeof response.error === 'string' && response.error.length > 0
                ? response.error
                : 'Failed to get stream, no stream object returned.',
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
        logger('error', 'Pinterest', `Upstream stream error: ${error.message}`)
        if (!stream.destroyed) {
          stream.destroy(error)
        }
      })

      return { stream, type: 'mp4' }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load stream.'
      logger('error', 'Pinterest', `Failed to load stream: ${message}`)
      return {
        exception: {
          message,
          severity: 'fault'
        }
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
      const errorMsg = err instanceof Error ? err.message : String(err)
      return {
        variant: variant.id,
        resolved: false,
        error: errorMsg
      }
    }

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

    const container = 'mp4'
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
      track: urlData.newTrack?.info || track,
      stream: streamResult.stream,
      container,
      codec,
      httpStatus: 200
    }
  }
}
