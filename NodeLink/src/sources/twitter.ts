import { PassThrough, type Readable } from 'node:stream'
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
import type {
  HttpRequestResult,
  TrackEncodeInput
} from '../typings/utils.types.ts'
import { encodeTrack, http1makeRequest, logger } from '../utils.ts'

const TWITTER_AUTH_BEARER =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'
const TWITTER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
const TWITTER_PATTERN =
  /https?:\/\/(?:(?:www|m(?:obile)?)\.)?(?:twitter|x)\.com\/(?:[^/]+)\/status\/(\d+)/i
const TWITTER_TOKEN_TTL_MS = 1000 * 60 * 60 * 3
const TWITTER_TRACK_CACHE_TTL_MS = 1000 * 60 * 60 * 2

const GRAPHQL_FEATURES: JsonRecord = {
  creator_subscriptions_tweet_preview_api_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: false,
  tweet_awards_web_tipping_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  responsive_web_media_download_video_enabled: false,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_enhance_cards_enabled: false
}

const GRAPHQL_FIELD_TOGGLES: JsonRecord = {
  withArticleRichContentState: false
}

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface TwitterRuntimeOptions {
  maxSearchResults?: number
  search?: {
    maxResults?: number
  }
}

interface TwitterTrackPluginInfo {
  [x: string]: unknown
  directUrl: string

  isHLS: boolean
}

interface TwitterTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: string | null

  isrc: null
}

interface TwitterTrackData {
  encoded: string

  info: TwitterTrackInfo

  pluginInfo: TwitterTrackPluginInfo
}

interface TwitterTrackUrlSuccess extends TrackUrlResult {
  url: string

  protocol: 'hls' | 'https'

  format: 'm3u8' | 'mp4'
}

interface TwitterAdditionalData {
  startTime?: number
}

interface TwitterTrackCacheManager {
  get: <T>(source: string, identifier: string) => T | null

  set: <T>(source: string, identifier: string, value: T, ttlMs?: number) => void
}

interface TwitterVariant {
  contentType: string | null

  bitrate: number | null

  url: string | null
}

interface TwitterResolvedTrackInput {
  identifier: string

  author: string

  length: number

  title: string

  uri: string

  artworkUrl: string | null

  directUrl: string
}

export default class TwitterSource
  implements SourceInstance, SourceVariantHandler
{
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'twitter.video.historyinmemes',
      name: 'Twitter/X video playback (historyinmemes)',
      input: {
        type: 'resolve',
        value: 'https://x.com/historyinmemes/status/1790637656616943991'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          title: {
            op: 'matches',
            value: 'One of the most intense moments in history'
          },
          author: {
            op: 'matches',
            value: 'Historic Vids'
          },
          sourceName: {
            op: 'equals',
            value: 'twitter'
          }
        },
        stream: {
          required: true,
          download: 'complete',
          minBytes: 50000,
          validFormats: [{ container: 'mp4', codec: 'aac' }]
        }
      }
    },
    {
      id: 'twitter.video.captainamerica',
      name: 'Twitter legacy video resolution (captainamerica)',
      input: {
        type: 'resolve',
        value: 'https://twitter.com/captainamerica/status/719944021058060289'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          author: {
            op: 'matches',
            value: 'Captain America'
          },
          sourceName: {
            op: 'equals',
            value: 'twitter'
          }
        }
      }
    },
    {
      id: 'twitter.video.topheroes',
      name: 'Twitter unified card video resolution (topheroes)',
      input: {
        type: 'resolve',
        value: 'https://x.com/TopHeroes_/status/2001950365332455490'
      },
      matrix: {
        variants: [{ id: 'Standard' }]
      },
      expect: {
        result: { type: 'track' },
        metadata: {
          author: {
            op: 'matches',
            value: 'Top Heroes'
          },
          sourceName: {
            op: 'equals',
            value: 'twitter'
          }
        }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly patterns: RegExp[]

  public readonly priority: number

  public guestToken: string | null

  public tokenExpiry: number
  private guestTokenRefresh?: Promise<boolean>

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.patterns = [TWITTER_PATTERN]
    this.priority = 70
    this.guestToken = null
    this.tokenExpiry = 0
    this.streamCapabilities = {
      heavyByDefault: true,
      protocols: ['hls', 'https'],
      formats: ['m3u8', 'mp4'],
      codecs: ['aac']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  public async setup(): Promise<boolean> {
    await this.refreshGuestToken()
    logger('info', 'Sources', 'Loaded Twitter (X) source.')
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    try {
      const features: JsonRecord = {
        responsive_web_graphql_timeline_navigation_enabled: true
      }
      const variables: JsonRecord = {
        rawQuery: `${query} filter:videos`,
        count: this.getMaxSearchResults(),
        querySource: 'typed_query',
        product: 'Latest'
      }
      const { body } = await this.callGraphQL(
        'gk_S_vsh_PyInisUnZun6Q/SearchTimeline',
        variables,
        features
      )

      const payload = this.parseJsonBody(body)
      if (!payload) {
        return { loadType: 'empty', data: {} }
      }

      const instructions = this.getSearchInstructions(payload)
      const tracks: TwitterTrackData[] = []

      for (const instruction of instructions) {
        const type = this.getString(instruction, 'type')
        if (type !== 'TimelineAddEntries') {
          continue
        }

        const entries = this.getArray(instruction, 'entries')
        for (const entryValue of entries) {
          const entry = this.getRecordFromValue(entryValue)
          if (!entry) {
            continue
          }

          const itemContent = this.getNestedRecord(entry, [
            'content',
            'itemContent',
            'tweet_results',
            'result'
          ])
          if (!itemContent) {
            continue
          }

          const tweetResult = this.unwrapTweetResult(itemContent)
          if (!tweetResult) {
            continue
          }

          const identifier = this.getTweetIdentifier(tweetResult)
          const trackInput = identifier
            ? this.extractTrackInputFromGraphql(
                tweetResult,
                `https://twitter.com/i/status/${identifier}`
              )
            : null

          if (!trackInput) {
            continue
          }

          tracks.push(this.buildTrack(trackInput))
          if (tracks.length >= this.getMaxSearchResults()) {
            return { loadType: 'search', data: tracks }
          }
        }
      }

      return tracks.length > 0
        ? { loadType: 'search', data: tracks }
        : { loadType: 'empty', data: {} }
    } catch (error) {
      logger(
        'error',
        'Twitter',
        `Search failed: ${error instanceof Error ? error.message : String(error)}`
      )
      return { loadType: 'empty', data: {} }
    }
  }

  public async resolve(url: string): Promise<SourceResult> {
    const match = url.match(TWITTER_PATTERN)
    const identifier = match?.[1]
    if (!identifier) {
      return { loadType: 'empty', data: {} }
    }

    try {
      const variables: JsonRecord = {
        tweetId: identifier,
        withCommunity: false,
        includePromotedContent: false,
        withVoice: false
      }

      const graphResponse = await this.callGraphQL(
        '2ICDjqPd81tulZcYrtpTuQ/TweetResultByRestId',
        variables
      )
      const graphPayload = this.parseJsonBody(graphResponse.body)

      if (graphPayload) {
        const resultRecord = this.getNestedRecord(graphPayload, [
          'data',
          'tweetResult',
          'result'
        ])
        const tweetResult = this.unwrapTweetResult(resultRecord)
        const graphTrack = tweetResult
          ? this.extractTrackInputFromGraphql(tweetResult, url)
          : null

        if (graphTrack) {
          return { loadType: 'track', data: this.buildTrack(graphTrack) }
        }
      }

      const syndicationToken = this.generateSyndicationToken(identifier)
      const syndicationResponse = await http1makeRequest(
        `https://cdn.syndication.twimg.com/tweet-result?id=${identifier}&token=${syndicationToken}&lang=en`,
        {
          headers: { 'User-Agent': 'Googlebot' }
        }
      )
      const syndicationPayload = this.parseJsonBody(syndicationResponse.body)
      const syndicationTrack = syndicationPayload
        ? this.extractTrackInputFromSyndication(
            identifier,
            syndicationPayload,
            url
          )
        : null

      if (syndicationTrack) {
        return { loadType: 'track', data: this.buildTrack(syndicationTrack) }
      }
    } catch (error) {
      logger(
        'error',
        'Twitter',
        `Resolution failed for ${identifier}: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    return { loadType: 'empty', data: {} }
  }

  public async getTrackUrl(
    track: TrackInfo & { pluginInfo?: Partial<TwitterTrackPluginInfo> },
    _itag?: number,
    forceRefresh = false
  ): Promise<TrackUrlResult> {
    const cacheManager = this.nodelink.trackCacheManager as
      | TwitterTrackCacheManager
      | undefined

    if (!forceRefresh && cacheManager) {
      const cached = cacheManager.get<TwitterTrackUrlSuccess>(
        'twitter',
        track.identifier
      )
      if (cached) {
        return cached
      }
    }

    if (track.pluginInfo?.directUrl) {
      const resolved = this.createTrackUrlResult(
        track.pluginInfo.directUrl,
        track.pluginInfo.isHLS === true
      )
      cacheManager?.set(
        'twitter',
        track.identifier,
        resolved,
        TWITTER_TRACK_CACHE_TTL_MS
      )
      return resolved
    }

    const resolvedTrack = await this.resolve(track.uri)
    const trackData = this.extractTrackFromResult(resolvedTrack)

    if (!trackData) {
      throw new Error('Failed to extract Twitter media URL')
    }

    const resolved = this.createTrackUrlResult(
      trackData.pluginInfo.directUrl,
      trackData.pluginInfo.isHLS
    )
    cacheManager?.set(
      'twitter',
      track.identifier,
      resolved,
      TWITTER_TRACK_CACHE_TTL_MS
    )
    return resolved
  }

  public async loadStream(
    _decodedTrack: TrackInfo,
    url: string,
    _protocol?: string,
    additionalData?: TwitterAdditionalData
  ): Promise<TrackStreamResult> {
    const streamHeaders: Record<string, string> = {
      'User-Agent': TWITTER_USER_AGENT,
      Referer: 'https://x.com/'
    }
    const localAddress = this.nodelink.routePlanner?.getIP?.() ?? null

    if (url.includes('.m3u8')) {
      const stream = new HLSHandler(url, {
        type: 'fmp4',
        strategy: 'segmented',
        headers: streamHeaders,
        localAddress,
        startTime: additionalData?.startTime ?? 0
      })

      return { stream, type: 'fmp4' }
    }

    const response = await http1makeRequest(url, {
      method: 'GET',
      headers: streamHeaders,
      streamOnly: true
    })

    if (response.error || !response.stream) {
      throw new Error(response.error ?? 'Failed to get Twitter media stream')
    }

    const stream = new PassThrough()
    const upstream = response.stream as unknown as Readable

    upstream.on('data', (chunk: Buffer) => {
      if (!stream.write(chunk)) upstream.pause()
    })
    stream.on('drain', () => {
      if (!stream.destroyed) upstream.resume()
    })
    upstream.on('end', () => {
      if (!stream.writableEnded) {
        stream.emit('finishBuffering')
        stream.end()
      }
    })
    upstream.on('error', (err: Error) => {
      if (!stream.destroyed) stream.destroy(err)
    })
    stream.on('close', () => {
      if (!upstream.destroyed) upstream.destroy()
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

  private async refreshGuestToken(): Promise<boolean> {
    this.guestTokenRefresh ??= this.activateGuestToken().finally(() => {
      this.guestTokenRefresh = undefined
    })
    return this.guestTokenRefresh
  }

  private async activateGuestToken(): Promise<boolean> {
    const endpoints = [
      'https://api.x.com/1.1/guest/activate.json',
      'https://api.twitter.com/1.1/guest/activate.json'
    ]

    for (const endpoint of endpoints) {
      try {
        const response = await http1makeRequest(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${TWITTER_AUTH_BEARER}`,
            'User-Agent': TWITTER_USER_AGENT
          }
        })

        const payload = this.parseJsonBody(response.body)
        const guestToken = payload
          ? this.getString(payload, 'guest_token')
          : null

        if (response.statusCode === 200 && guestToken) {
          this.guestToken = guestToken
          this.tokenExpiry = Date.now() + TWITTER_TOKEN_TTL_MS
          return true
        }
      } catch (error) {
        logger(
          'debug',
          'Twitter',
          `Guest token activation failed on ${endpoint}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    return false
  }

  private generateSyndicationToken(identifier: string): string {
    return ((Number(identifier) / 1e15) * Math.PI)
      .toString(36)
      .replace(/[0.]/g, '')
  }

  private async callGraphQL(
    operation: string,
    variables: JsonRecord,
    features: JsonRecord = GRAPHQL_FEATURES,
    fieldToggles: JsonRecord = GRAPHQL_FIELD_TOGGLES
  ): Promise<HttpRequestResult> {
    if (!this.guestToken || Date.now() > this.tokenExpiry) {
      await this.refreshGuestToken()
    }

    const queryParts = [
      `variables=${encodeURIComponent(JSON.stringify(variables))}`,
      `features=${encodeURIComponent(JSON.stringify(features))}`
    ]

    if (fieldToggles && Object.keys(fieldToggles).length > 0) {
      queryParts.push(
        `fieldToggles=${encodeURIComponent(JSON.stringify(fieldToggles))}`
      )
    }

    const queryString = queryParts.join('&')
    const endpoints = [
      `https://x.com/i/api/graphql/${operation}?${queryString}`,
      `https://twitter.com/i/api/graphql/${operation}?${queryString}`
    ]

    for (const url of endpoints) {
      try {
        const response = await http1makeRequest(url, {
          headers: {
            Authorization: `Bearer ${TWITTER_AUTH_BEARER}`,
            'x-guest-token': this.guestToken ?? '',
            'x-twitter-active-user': 'yes',
            'x-twitter-client-language': 'en',
            'User-Agent': TWITTER_USER_AGENT,
            Referer: 'https://x.com/'
          }
        })

        if (response.statusCode === 200) {
          return response
        }
      } catch {
      }
    }

    return { statusCode: 500, body: null, headers: {} }
  }

  private getMaxSearchResults(): number {
    const options = this.nodelink.options as TwitterRuntimeOptions
    const limit = options.search?.maxResults

    return typeof limit === 'number' && Number.isInteger(limit) && limit > 0
      ? limit
      : 10
  }

  private getSearchInstructions(payload: JsonRecord): JsonRecord[] {
    const timeline = this.getNestedRecord(payload, [
      'data',
      'search_by_raw_query',
      'search_timeline',
      'timeline'
    ])
    const instructions = timeline ? this.getArray(timeline, 'instructions') : []

    return instructions
      .map((value) => this.getRecordFromValue(value))
      .filter((record): record is JsonRecord => record !== null)
  }

  private unwrapTweetResult(value?: JsonRecord | null): JsonRecord | null {
    if (!value) {
      return null
    }

    const typename = this.getString(value, '__typename')
    if (typename === 'TweetWithVisibilityResults') {
      return this.getRecord(value, 'tweet')
    }

    return value
  }

  private getTweetIdentifier(result: JsonRecord): string | null {
    const legacy = this.getRecord(result, 'legacy')
    return legacy ? this.getString(legacy, 'id_str') : null
  }

  private extractTrackInputFromGraphql(
    result: JsonRecord,
    url: string
  ): TwitterResolvedTrackInput | null {
    let tweet = result
    if (this.getString(tweet, '__typename') === 'TweetWithVisibilityResults') {
      const unwrapped = this.getRecord(tweet, 'tweet')
      if (unwrapped) tweet = unwrapped
    }

    const legacy = this.getRecord(tweet, 'legacy')
    if (!legacy) {
      return null
    }

    const identifier =
      this.getString(legacy, 'id_str') ?? this.getString(tweet, 'rest_id')
    const text =
      this.getString(legacy, 'full_text') ?? this.getString(legacy, 'text')

    let media = this.findMediaRecord(
      this.getNestedRecord(legacy, ['extended_entities'])
    )

    if (!media) {
      const retweeted = this.getNestedRecord(legacy, [
        'retweeted_status_result',
        'result'
      ])
      if (retweeted) {
        media = this.findMediaRecord(
          this.getNestedRecord(retweeted, ['legacy', 'extended_entities'])
        )
      }
    }

    if (!media) {
      const quoted = this.getNestedRecord(tweet, [
        'quoted_status_result',
        'result'
      ])
      if (quoted) {
        media = this.findMediaRecord(
          this.getNestedRecord(quoted, ['legacy', 'extended_entities'])
        )
      }
    }

    let cardArtworkUrl: string | null = null
    let cardDuration: number | null = null
    let cardVariants: TwitterVariant[] = []

    if (!media) {
      const card = this.getRecord(tweet, 'card')
      const bindingValues = card
        ? this.getArray(
            this.getRecord(card, 'legacy') ?? card,
            'binding_values'
          )
        : []
      for (const val of bindingValues) {
        const bindingRecord = this.getRecordFromValue(val)
        if (this.getString(bindingRecord ?? {}, 'key') === 'unified_card') {
          const stringVal = this.getNestedRecord(bindingRecord ?? {}, ['value'])
          const jsonStr = this.getString(stringVal ?? {}, 'string_value')
          if (jsonStr) {
            try {
              const parsed = JSON.parse(jsonStr)
              const mediaEntities = parsed.media_entities
              if (mediaEntities && typeof mediaEntities === 'object') {
                for (const entity of Object.values(mediaEntities)) {
                  const entRecord = entity as JsonRecord
                  if (
                    entRecord.type === 'video' ||
                    entRecord.type === 'animated_gif'
                  ) {
                    const videoInfo = this.getRecord(entRecord, 'video_info')
                    if (videoInfo) {
                      cardVariants = this.getVariants(videoInfo, 'variants')
                      cardArtworkUrl = this.getString(
                        entRecord,
                        'media_url_https'
                      )
                      cardDuration = this.getNumber(
                        videoInfo,
                        'duration_millis'
                      )
                      break
                    }
                  }
                }
              }
            } catch {
            }
          }
        }
      }
    }

    const variants = media
      ? this.getVariants(this.getRecord(media, 'video_info') ?? {}, 'variants')
      : cardVariants
    const bestVariant = this.selectBestVariant(variants)

    if (!identifier || !bestVariant?.url) {
      return null
    }

    const videoInfo = media ? this.getRecord(media, 'video_info') : null
    const authorName =
      this.getString(
        this.getNestedRecord(tweet, [
          'core',
          'user_results',
          'result',
          'legacy'
        ]) ?? {},
        'name'
      ) ?? 'Twitter User'

    return {
      identifier,
      author: authorName,
      length:
        (videoInfo ? this.getNumber(videoInfo, 'duration_millis') : null) ??
        cardDuration ??
        0,
      title: this.normalizeTitle(text),
      uri: url,
      artworkUrl: media
        ? this.getString(media, 'media_url_https')
        : cardArtworkUrl,
      directUrl: bestVariant.url
    }
  }

  private extractTrackInputFromSyndication(
    identifier: string,
    payload: JsonRecord,
    url: string
  ): TwitterResolvedTrackInput | null {
    const media =
      this.getRecord(payload, 'video') ??
      this.getRecordFromValue(this.getArray(payload, 'mediaDetails')[0])
    if (!media) {
      return null
    }

    const variants = this.getVariants(media, 'variants')
    const bestVariant = this.selectBestVariant(variants)
    if (!bestVariant?.url) {
      return null
    }

    const user = this.getRecord(payload, 'user')
    const authorName = user ? this.getString(user, 'name') : null

    return {
      identifier,
      author: authorName ?? 'Twitter User',
      length: this.getNumber(media, 'durationMs') ?? 0,
      title: this.normalizeTitle(this.getString(payload, 'text')),
      uri: url,
      artworkUrl: this.getString(media, 'poster'),
      directUrl: bestVariant.url
    }
  }

  private buildTrack(input: TwitterResolvedTrackInput): TwitterTrackData {
    const isHLS = input.directUrl.includes('.m3u8')
    const info: TwitterTrackInfo = {
      identifier: input.identifier,
      isSeekable: true,
      author: input.author,
      length: input.length,
      isStream: isHLS,
      position: 0,
      title: input.title,
      uri: input.uri,
      artworkUrl: input.artworkUrl,
      isrc: null,
      sourceName: 'twitter',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo: {
        directUrl: input.directUrl,
        isHLS
      }
    }
  }

  private extractTrackFromResult(
    result: SourceResult
  ): TwitterTrackData | null {
    if (result.loadType === 'track') {
      const resultData = result.data as unknown as TwitterTrackData
      if (this.isTrackData(resultData)) {
        return resultData
      }
    }

    return null
  }

  private createTrackUrlResult(
    url: string,
    isHLS: boolean
  ): TwitterTrackUrlSuccess {
    return {
      url,
      protocol: isHLS ? 'hls' : 'https',
      format: isHLS ? 'm3u8' : 'mp4'
    }
  }

  private findMediaRecord(record: JsonRecord | null): JsonRecord | null {
    if (!record) {
      return null
    }

    const mediaEntries = this.getArray(record, 'media')
    for (const mediaValue of mediaEntries) {
      const media = this.getRecordFromValue(mediaValue)
      if (!media) {
        continue
      }

      const type = this.getString(media, 'type')
      if (type === 'video' || type === 'animated_gif') {
        return media
      }
    }

    return null
  }

  private getVariants(record: JsonRecord, key: string): TwitterVariant[] {
    return this.getArray(record, key)
      .map((value) => this.getRecordFromValue(value))
      .filter((variant): variant is JsonRecord => variant !== null)
      .map((variant) => {
        const rawUrl =
          this.getString(variant, 'url') ?? this.getString(variant, 'src')
        const contentType =
          this.getString(variant, 'content_type') ??
          this.getString(variant, 'type')

        return {
          contentType,
          bitrate:
            this.getNumber(variant, 'bitrate') ??
            this.estimateVariantBitrate(rawUrl),
          url: rawUrl
        }
      })
  }

  private selectBestVariant(variants: TwitterVariant[]): TwitterVariant | null {
    const mp4Variants = variants
      .filter((variant) => variant.contentType === 'video/mp4' && !!variant.url)
      .sort((left, right) => (right.bitrate ?? 0) - (left.bitrate ?? 0))

    if (mp4Variants.length > 0) {
      return mp4Variants[0] ?? null
    }

    return (
      variants.find(
        (variant) =>
          variant.contentType === 'application/x-mpegURL' && !!variant.url
      ) ?? null
    )
  }

  private estimateVariantBitrate(url: string | null): number | null {
    if (!url) {
      return null
    }

    const match = url.match(/\/(\d+)x(\d+)\//)
    if (!match?.[1] || !match?.[2]) {
      return null
    }

    return Number.parseInt(match[1], 10) * Number.parseInt(match[2], 10)
  }

  private normalizeTitle(text: string | null): string {
    const value = text?.split('https://t.co')[0]?.trim()
    return value || 'Twitter Content'
  }

  private parseJsonBody(body: HttpRequestResult['body']): JsonRecord | null {
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      !Buffer.isBuffer(body)
    ) {
      return body as JsonRecord
    }

    const textBody = this.getTextBody({ body })
    if (!textBody) {
      return null
    }

    try {
      const parsed = JSON.parse(textBody)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as JsonRecord)
        : null
    } catch {
      return null
    }
  }

  private getRecord(record: JsonRecord, key: string): JsonRecord | null {
    return this.getRecordFromValue(record[key])
  }

  private getNestedRecord(
    record: JsonRecord | null,
    path: string[]
  ): JsonRecord | null {
    let current = record

    for (const key of path) {
      if (!current) {
        return null
      }

      current = this.getRecord(current, key)
    }

    return current
  }

  private getRecordFromValue(value?: JsonValue): JsonRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as JsonRecord)
      : null
  }

  private getValue(record: JsonRecord, key: string): JsonValue | undefined {
    return record[key]
  }

  private getArray(record: JsonRecord, key: string): JsonValue[] {
    const value = this.getValue(record, key)
    return Array.isArray(value) ? value : []
  }

  private getString(record: JsonRecord, key: string): string | null {
    const value = this.getValue(record, key)

    if (typeof value === 'string') {
      return value
    }

    if (typeof value === 'number') {
      return String(value)
    }

    return null
  }

  private getNumber(record: JsonRecord, key: string): number | null {
    const value = this.getValue(record, key)
    return typeof value === 'number' ? value : null
  }

  private getTextBody(
    response: Pick<HttpRequestResult, 'body'>
  ): string | null {
    if (typeof response.body === 'string') {
      return response.body
    }

    if (Buffer.isBuffer(response.body)) {
      return response.body.toString('utf8')
    }

    return response.body !== undefined && response.body !== null
      ? String(response.body)
      : null
  }

  private isTrackData(
    value: JsonValue | TwitterTrackData | undefined
  ): value is TwitterTrackData {
    const record = this.getRecordFromValue(value as JsonValue)
    if (!record) {
      return false
    }

    const encoded = this.getValue(record, 'encoded')
    const info = this.getRecord(record, 'info')
    const pluginInfo = this.getRecord(record, 'pluginInfo')
    const title = info ? this.getValue(info, 'title') : undefined
    const author = info ? this.getValue(info, 'author') : undefined
    const uri = info ? this.getValue(info, 'uri') : undefined
    const directUrl = pluginInfo
      ? this.getValue(pluginInfo, 'directUrl')
      : undefined
    const isHLS = pluginInfo ? this.getValue(pluginInfo, 'isHLS') : undefined

    return (
      typeof encoded === 'string' &&
      !!info &&
      typeof title === 'string' &&
      typeof author === 'string' &&
      typeof uri === 'string' &&
      !!pluginInfo &&
      typeof directUrl === 'string' &&
      typeof isHLS === 'boolean'
    )
  }
}
