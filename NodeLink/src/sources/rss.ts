import type {
  SourceInstance,
  SourceResult,
  TrackInfo,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type {
  HttpResponseHeaders,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

const RSS_PATTERN = /https?:\/\/.+(\.rss|\.rrs)(\?.*)?$/i
const PODCAST_RSS_PATTERN = /https?:\/\/.+\/podcast\/rss(\?.*)?$/i

interface RssTrackPluginInfo {
  [x: string]: unknown
  enclosureType: string | null

  itemUrl: string

  feedUrl: string
}

interface RssTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface RssTrackData {
  encoded: string

  info: RssTrackInfo

  pluginInfo: RssTrackPluginInfo
}

interface RssPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo: {
    feedUrl: string
  }

  tracks: RssTrackData[]
}

export default class RssSource implements SourceInstance {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'rss.feed.playlist',
      name: 'RSS Podcast Feed resolution (Buzzsprout)',
      input: {
        type: 'resolve',
        value: 'https://feeds.buzzsprout.com/1.rss'
      },
      expect: {
        result: { type: 'playlist' },
        collection: { minItems: 1 },
        metadata: {
          sourceName: { op: 'equals', value: 'rss' }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly patterns: RegExp[]

  public readonly priority: number

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.patterns = [RSS_PATTERN, PODCAST_RSS_PATTERN]
    this.priority = 50
    this.streamCapabilities = {
      protocols: ['http', 'https'],
      formats: ['mp3', 'm4a', 'ogg'],
      codecs: ['mpeg', 'aac', 'vorbis']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    return true
  }

  public async search(_query: string): Promise<SourceResult> {
    return { loadType: 'empty', data: {} }
  }

  public async resolve(url: string): Promise<SourceResult> {
    try {
      const { body, statusCode, headers } = await http1makeRequest(url)
      if (statusCode !== 200 || typeof body !== 'string') {
        return { loadType: 'empty', data: {} }
      }

      const contentType = this.getContentType(headers)
      if (!contentType.includes('xml') && !body.includes('<rss')) {
        return { loadType: 'empty', data: {} }
      }

      const channelXml = this.extractFirstTag(body, 'channel') ?? ''
      const channelTitle =
        this.extractTagText(channelXml, 'title') ?? 'RSS Feed'
      const channelImage =
        this.extractTagAttribute(channelXml, 'itunes:image', 'href') ??
        this.extractTagText(
          this.extractFirstTag(channelXml, 'image') ?? '',
          'url'
        ) ??
        null

      const items = this.extractItems(body)
      if (items.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const tracks: RssTrackData[] = []

      for (const itemXml of items) {
        const title = this.extractTagText(itemXml, 'title') ?? 'Untitled'
        const author =
          this.extractTagText(itemXml, 'itunes:author') ??
          this.extractTagText(itemXml, 'dc:creator') ??
          this.extractTagText(channelXml, 'itunes:author') ??
          this.extractTagText(channelXml, 'author') ??
          'Unknown Artist'
        const enclosureTag = this.extractEnclosureTag(itemXml)
        const enclosureUrl = this.extractAttribute(enclosureTag, 'url')
        const enclosureType = this.extractAttribute(enclosureTag, 'type')
        const itemUrl =
          this.extractTagText(itemXml, 'link') ?? enclosureUrl ?? url
        const guid = this.extractTagText(itemXml, 'guid') ?? itemUrl
        const durationText = this.extractTagText(itemXml, 'itunes:duration')
        const artwork =
          this.extractTagAttribute(itemXml, 'itunes:image', 'href') ??
          channelImage

        if (!enclosureUrl) {
          continue
        }

        const trackInfo: RssTrackInfo = {
          identifier: guid,
          isSeekable: true,
          author: author.trim() || 'Unknown Artist',
          length: this.parseDurationMs(durationText),
          isStream: false,
          position: 0,
          title: title.trim() || 'Untitled',
          uri: enclosureUrl,
          artworkUrl: artwork,
          isrc: null,
          sourceName: 'rss',
          details: []
        }

        tracks.push({
          encoded: encodeTrack(trackInfo),
          info: trackInfo,
          pluginInfo: {
            enclosureType,
            itemUrl,
            feedUrl: url
          }
        })
      }

      if (tracks.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      const playlistData: RssPlaylistData = {
        info: { name: channelTitle, selectedTrack: 0 },
        pluginInfo: { feedUrl: url },
        tracks
      }

      return {
        loadType: 'playlist',
        data: playlistData
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'RSS resolution failed.'
      logger('error', 'RSS', `Resolve failed: ${message}`)
      return {
        loadType: 'error',
        exception: { message, severity: 'fault' }
      }
    }
  }

  public async getTrackUrl(track: TrackInfo): Promise<TrackUrlResult> {
    const url = track.uri
    if (!url) {
      return {
        url: '',
        protocol: 'http',
        format: 'mp3',
        exception: {
          message: 'Missing enclosure URL.',
          severity: 'common'
        }
      }
    }

    return {
      url,
      protocol: url.startsWith('https://') ? 'https' : 'http',
      format: this.guessFormatFromUrl(url)
    }
  }

  private extractItems(xml: string): string[] {
    const items: string[] = []
    const itemExpression = /<item\b[^>]*>([\s\S]*?)<\/item>/gi
    let match: RegExpExecArray | null

    do {
      match = itemExpression.exec(xml)
      if (match?.[1]) {
        items.push(match[1])
      }
    } while (match !== null)

    return items
  }

  private extractFirstTag(xml: string, tag: string): string | null {
    const tagExpression = this.buildTagRegex(tag)
    const match = tagExpression.exec(xml)
    return match?.[1] ?? null
  }

  private extractTagText(xml: string, tag: string): string | null {
    const content = this.extractFirstTag(xml, tag)
    if (!content) {
      return null
    }

    const cdataMatch = content.match(/<!\[CDATA\[([\s\S]*?)\]\]>/i)
    if (cdataMatch?.[1]) {
      return cdataMatch[1].trim()
    }

    return content.replace(/<[^>]+>/g, '').trim()
  }

  private extractTagAttribute(
    xml: string,
    tag: string,
    attribute: string
  ): string | null {
    const tagExpression = new RegExp(`<${this.escape(tag)}\\b[^>]*>`, 'i')
    const match = tagExpression.exec(xml)
    if (!match?.[0]) {
      return null
    }

    return this.extractAttribute(match[0], attribute)
  }

  private extractAttribute(tag: string, attribute: string): string | null {
    const attributeExpression = new RegExp(
      `${this.escape(attribute)}=(["'])([^"']+)\\1`,
      'i'
    )
    const match = attributeExpression.exec(tag)
    return match?.[2] ?? null
  }

  private buildTagRegex(tag: string): RegExp {
    return new RegExp(
      `<${this.escape(tag)}\\b[^>]*>([\\s\\S]*?)<\\/${this.escape(tag)}>`,
      'i'
    )
  }

  private extractEnclosureTag(xml: string): string {
    const match = xml.match(/<enclosure\b[^>]*\/?>/i)
    return match?.[0] ?? ''
  }

  private escape(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  private parseDurationMs(text: string | null): number {
    if (!text) {
      return 0
    }

    const trimmed = text.trim()
    if (/^\d+$/.test(trimmed)) {
      return Number.parseInt(trimmed, 10) * 1000
    }

    const parts = trimmed.split(':').map((part) => Number.parseInt(part, 10))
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

  private guessFormatFromUrl(url: string): string {
    const [lower] = url.toLowerCase().split('?')
    if (!lower) {
      return 'mp3'
    }

    if (lower.endsWith('.m4a') || lower.endsWith('.aac')) {
      return 'm4a'
    }

    if (lower.endsWith('.ogg') || lower.endsWith('.oga')) {
      return 'ogg'
    }

    if (lower.endsWith('.wav')) {
      return 'wav'
    }

    if (lower.endsWith('.m3u8')) {
      return 'm3u8'
    }

    return 'mp3'
  }

  private getContentType(headers: HttpResponseHeaders | undefined): string {
    const value = headers?.['content-type']
    if (Array.isArray(value)) {
      return String(value[0] ?? '').toLowerCase()
    }

    return String(value ?? '').toLowerCase()
  }
}
