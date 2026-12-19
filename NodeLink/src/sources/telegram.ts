import { PassThrough } from 'node:stream'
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

interface TelegramTrackPluginInfo {
  [x: string]: unknown
  directUrl: string
}

interface TelegramTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface TelegramTrackData {
  encoded: string

  info: TelegramTrackInfo

  pluginInfo: TelegramTrackPluginInfo
}

interface TelegramPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo: Record<string, unknown>

  tracks: TelegramTrackData[]
}

export default class TelegramSource
  implements SourceInstance, SourceVariantHandler
{
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'telegram.video.stream',
      name: 'Telegram standard t.me video playback',
      input: {
        type: 'resolve',
        value: 'https://t.me/telegram/207'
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
            value: 'Telegram'
          },
          sourceName: {
            op: 'equals',
            value: 'telegram'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 100000,
          validFormats: [{ container: 'mp4', codec: 'aac' }]
        }
      }
    },
    {
      id: 'telegram.domain.short',
      name: 'Telegram short domain telegram.me',
      input: {
        type: 'resolve',
        value: 'https://telegram.me/telegram/207'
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
            value: 'Telegram'
          },
          sourceName: {
            op: 'equals',
            value: 'telegram'
          }
        }
      }
    },
    {
      id: 'telegram.domain.alternate',
      name: 'Telegram alternate domain telegram.dog',
      input: {
        type: 'resolve',
        value: 'https://telegram.dog/telegram/207'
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
            value: 'Telegram'
          },
          sourceName: {
            op: 'equals',
            value: 'telegram'
          }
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
    this.patterns = [
      /^https?:\/\/(?:t\.me|telegram\.me|telegram\.dog)\/([^/?#]+)\/(\d+)(?:\/|[?#].*)?$/i
    ]
    this.searchTerms = []
    this.priority = 80
    this.streamCapabilities = {
      protocols: ['https'],
      formats: ['mp4'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    logger('info', 'Sources', 'Loaded Telegram source.')
    return true
  }

  public async search(_query: string): Promise<SourceResult> {
    return { loadType: 'empty', data: {} }
  }

  private _isTelegramUrl(candidate: URL | string): boolean {
    try {
      const parsed =
        typeof candidate === 'string' ? new URL(candidate) : candidate
      return (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        ['t.me', 'telegram.me', 'telegram.dog'].includes(
          parsed.hostname.toLowerCase()
        )
      )
    } catch {
      return false
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    const messagePattern = this.patterns[0]
    const match = messagePattern?.exec(url)
    if (!match?.[1] || !match[2]) {
      return { loadType: 'empty', data: {} }
    }

    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      return { loadType: 'empty', data: {} }
    }

    if (!this._isTelegramUrl(parsedUrl)) {
      return { loadType: 'empty', data: {} }
    }

    const channelId = match[1]
    const messageId = match[2]
    const embedUrl = new URL(
      `https://${parsedUrl.hostname}/${encodeURIComponent(channelId)}/${encodeURIComponent(messageId)}?embed=1`
    )

    try {
      const { body, error, statusCode } = await http1makeRequest(
        embedUrl.toString(),
        {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Encoding': 'identity'
          },
          shouldFollowRedirect: (nextUrl) => this._isTelegramUrl(nextUrl)
        }
      )

      if (error || statusCode !== 200 || typeof body !== 'string') {
        return {
          loadType: 'error',
          exception: {
            message:
              error || `Telegram embed request returned status ${statusCode}`,
            severity: 'fault'
          }
        }
      }

      const author = this.extractAuthor(body)
      const description = this.extractDescription(body)
      const title = description.split('\n')[0] || `Telegram Video ${messageId}`
      const videoBlocks = Array.from(
        body.matchAll(
          /<a class="tgme_widget_message_video_player([\s\S]*?)<\/time>/g
        )
      )

      if (videoBlocks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const tracks: TelegramTrackData[] = []
      for (const [index, block] of videoBlocks.entries()) {
        const content = block[0]
        const videoUrl = content.match(/<video[^>]+src="([^"]+)"/)?.[1]
        if (!videoUrl) {
          continue
        }

        const artworkUrl =
          content.match(
            /tgme_widget_message_video_thumb"[^>]+background-image:url\('([^']+)'\)/
          )?.[1] ?? null

        const trackInfo: TelegramTrackInfo = {
          identifier: `${channelId}/${messageId}/${index}`,
          isSeekable: true,
          author,
          length: this.parseDurationMs(content),
          isStream: false,
          position: 0,
          title: index === 0 ? title : `${title} (Video ${index + 1})`,
          uri: url,
          artworkUrl,
          isrc: null,
          sourceName: 'telegram',
          details: []
        }

        tracks.push({
          encoded: encodeTrack(trackInfo),
          info: trackInfo,
          pluginInfo: {
            directUrl: videoUrl
          }
        })
      }

      if (tracks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const isSingle = url.includes('?single') || url.includes('&single')
      if (isSingle || tracks.length === 1) {
        const firstTrack = tracks[0]
        return firstTrack
          ? { loadType: 'track', data: firstTrack }
          : { loadType: 'empty', data: {} }
      }

      const playlistData: TelegramPlaylistData = {
        info: {
          name: title,
          selectedTrack: 0
        },
        pluginInfo: {} as Record<string, unknown>,
        tracks
      }

      return {
        loadType: 'playlist',
        data: playlistData
      }
    } catch (error) {
      return {
        loadType: 'error',
        exception: {
          message:
            error instanceof Error
              ? error.message
              : 'Telegram resolution failed.',
          severity: 'fault'
        }
      }
    }
  }

  public async getTrackUrl(
    track: TrackInfo,
    _itag?: number,
    _isRecovering?: boolean
  ): Promise<TrackUrlResult> {
    const pluginInfo = (track as { pluginInfo?: TelegramTrackPluginInfo })
      .pluginInfo
    if (pluginInfo?.directUrl) {
      return {
        url: pluginInfo.directUrl,
        protocol: 'https',
        format: 'mp4'
      }
    }

    const result = await this.resolve(track.uri)
    const resultData = result as {
      loadType?: string
      data?: TelegramTrackData | TelegramPlaylistData
    }

    if (resultData.loadType === 'track') {
      const singleTrack = resultData.data as TelegramTrackData
      return {
        url: singleTrack.pluginInfo.directUrl,
        protocol: 'https',
        format: 'mp4'
      }
    }

    if (resultData.loadType === 'playlist') {
      const playlist = resultData.data as TelegramPlaylistData
      const parts = track.identifier.split('/')
      const lastPart = parts[parts.length - 1]
      const index = Number.parseInt(lastPart ?? '0', 10)
      const selectedTrack = playlist.tracks[index] ?? playlist.tracks[0]

      if (selectedTrack) {
        return {
          url: selectedTrack.pluginInfo.directUrl,
          protocol: 'https',
          format: 'mp4'
        }
      }
    }

    throw new Error('Failed to get track URL')
  }

  public async loadStream(
    _decodedTrack: TrackInfo,
    url: string,
    _protocol?: string,
    _additionalData?: Record<string, unknown>
  ): Promise<TrackStreamResult> {
    const response = await http1makeRequest(url, {
      method: 'GET',
      streamOnly: true,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: 'https://t.me/'
      }
    })

    if (response.error || !response.stream) {
      throw new Error(response.error || 'Failed to get stream')
    }

    if (response.statusCode && response.statusCode >= 400) {
      throw new Error(`Telegram returned status ${response.statusCode}`)
    }

    const stream = new PassThrough()
    const upstream = response.stream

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

    upstream.on('error', (err: Error) => {
      if (!stream.destroyed) {
        stream.destroy(err)
      }
    })

    return { stream, type: 'video/mp4' }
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

    let streamResult: TrackStreamResult
    try {
      streamResult = await this.loadStream(track, urlData.url)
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

  private extractAuthor(html: string): string {
    return (
      html
        .match(
          /class="tgme_widget_message_author[^>]*>[\s\S]*?<span dir="auto">([^<]+)<\/span>/
        )?.[1]
        ?.trim() ?? 'Telegram Channel'
    )
  }

  private extractDescription(html: string): string {
    const text = html.match(
      /class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/
    )?.[1]
    if (!text) {
      return ''
    }

    return text
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .trim()
  }

  private parseDurationMs(html: string): number {
    const durationText =
      html.match(/<time[^>]+duration[^>]*>([\d:]+)<\/time>/)?.[1] ??
      html.match(
        /class="tgme_widget_message_video_duration">([\d:]+)<\/time>/
      )?.[1]

    if (!durationText) {
      return 0
    }

    const parts = durationText
      .split(':')
      .map((part) => Number.parseInt(part, 10))
    if (parts.some((part) => Number.isNaN(part))) {
      return 0
    }

    const [first, second, third] = parts
    if (
      parts.length === 3 &&
      first !== undefined &&
      second !== undefined &&
      third !== undefined
    ) {
      return (first * 3600 + second * 60 + third) * 1000
    }

    if (parts.length === 2 && first !== undefined && second !== undefined) {
      return (first * 60 + second) * 1000
    }

    return 0
  }
}
