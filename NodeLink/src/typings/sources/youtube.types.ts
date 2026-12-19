import type { Readable } from 'node:stream'
import type {
  HttpRequestOptions,
  HttpRequestResult,
  NodelinkRuntime
} from '../utils.types.ts'
import type { ClientInfoMsg, PreviousSessionState } from './sabr.types.ts'
import type { TrackInfo } from './source.types.ts'

export const YOUTUBE_CONSTANTS = {
  VIDEO: 0,

  PLAYLIST: 1,

  SHORTS: 2,

  UNKNOWN: -1
} as const

export type YOUTUBE_CONSTANTS_TYPE =
  (typeof YOUTUBE_CONSTANTS)[keyof typeof YOUTUBE_CONSTANTS]

export interface IOAuth {
  getAccessToken(): Promise<string | null>

  getAuthHeaders(): Promise<Record<string, string>>

  hasRefreshToken(): boolean
}

export interface ICachedPlayerScript {
  url: string

  expireTimestampMs: number
}

export interface ICipherManager {
  getCachedPlayerScript(): Promise<ICachedPlayerScript | null>

  getTimestamp(playerUrl: string): Promise<string>

  resolveUrl(
    streamUrl: string,
    encryptedSignature: string | null,
    nParam: string | null,
    signatureKey: string | null,
    playerScript: ICachedPlayerScript,
    context?: YouTubeContext
  ): Promise<string>
}

export interface YouTubeContext {
  client: {
    screenDensityFloat?: number

    screenHeightPoints?: number

    screenPixelDensity?: number

    screenWidthPoints?: number

    hl: string

    gl: string

    visitorData: string | null

    clientName?: string

    clientVersion?: string

    platform?: string

    osName?: string

    utcOffsetMinutes?: number

    osVersion?: string

    userAgent?: string

    clientFormFactor?: string

    userInterfaceTheme?: string

    browserName?: string

    browserVersion?: string
  }
}

export interface YouTubeClientContext {
  client: {
    clientName: string

    clientVersion: string

    platform?: string

    userAgent: string

    hl: string

    gl: string

    visitorData?: string | null

    [key: string]: unknown
  }

  user?: {
    lockedSafetyMode?: boolean

    [key: string]: unknown
  }

  request?: {
    useSsl?: boolean

    [key: string]: unknown
  }

  [key: string]: unknown
}

export interface YouTubeThumbnail {
  url: string

  width?: number

  height?: number
}

export interface YouTubeTextRun {
  text: string

  navigationEndpoint?: unknown
}

export interface YouTubeText {
  runs?: YouTubeTextRun[]

  simpleText?: string
}

export interface YouTubeRenderer {
  videoId?: string

  playlistId?: string

  channelId?: string

  title?: string | YouTubeText

  author?: string

  thumbnail?: {
    thumbnails?: YouTubeThumbnail[]

    musicThumbnailRenderer?: {
      thumbnail?: {
        thumbnails?: YouTubeThumbnail[]
      }
    }
  }

  lengthText?: YouTubeText

  lengthSeconds?: string | number

  isLive?: boolean

  shortBylineText?: YouTubeText

  longBylineText?: YouTubeText

  ownerText?: YouTubeText

  viewCountText?: YouTubeText

  shortViewCountText?: YouTubeText

  publishedTimeText?: YouTubeText

  videoCountText?: YouTubeText

  subscriberCountText?: YouTubeText

  videoCount?: string | number

  subscriberCount?: string | number

  handle?: string

  displayName?: YouTubeText

  attributedTitle?: {
    content: string
  }

  flexColumns?: Array<{
    musicResponsiveListItemFlexColumnRenderer?: {
      text?: YouTubeText
    }
  }>

  _type?: string

  channelRenderer?: YouTubeRenderer

  ownerBadges?: unknown[]

  accessibility?: {
    accessibilityData: {
      label: string
    }
  }

  elementRenderer?: {
    newElement?: {
      type?: {
        componentType?: {
          model?: {
            compactChannelModel?: {
              compactChannelData?: YouTubeRenderer
            }
            compactPlaylistModel?: {
              compactPlaylistData?: YouTubeRenderer
            }
          }
        }
      }
    }
  }

  channelVideoPlayerRenderer?: {
    videoId: string
    title?: YouTubeText
    description?: YouTubeText
  }

  [key: string]: unknown
}

export interface YouTubePlayerResponse {
  videoDetails?: {
    videoId: string

    title: string

    author: string

    viewCount?: string | number

    keywords?: string[]

    shortDescription?: string

    isLiveContent?: boolean

    channelId?: string

    thumbnail?: {
      thumbnails: YouTubeThumbnail[]
    }

    publishDate?: string

    [key: string]: unknown
  }

  microformat?: {
    playerMicroformatRenderer: {
      title: YouTubeText | string
      ownerChannelName: string
      publishDate?: string
      uploadDate?: string
      category?: string
      likeCount?: string | number
      [key: string]: unknown
    }
    microformatDataRenderer: {
      urlCanonical: string
      title: string
      description: string
      thumbnail: unknown[]
      siteName: string
      appName: string
      androidPackage: string
      iosAppStoreId: string
      iosAppArguments: string
      ogType: string
      urlApplinksIos: string
      urlApplinksAndroid: string
      urlTwitterIos: string
      urlTwitterAndroid: string
      twitterCardType: string
      twitterSiteHandle: string
      schemaDotOrgType: string
      noindex: boolean
      unlisted: boolean
      paid: boolean
      familySafe: boolean
      availableCountries: unknown[]
      pageOwnerDetails: Record<string, unknown>
      videoDetails: Record<string, unknown>
      linkAlternates: unknown[]
      viewCount: string
      publishDate: string
      category: string
      uploadDate: string
      [key: string]: unknown
    }
  }

  playabilityStatus?: {
    status: string

    reason?: string

    [key: string]: unknown
  }

  streamingData?: {
    formats?: unknown[]

    adaptiveFormats?: string[]

    hlsManifestUrl?: string

    serverAbrStreamingUrl?: string

    [key: string]: unknown
  }

  captions?: Record<string, unknown>

  responseContext?: Record<string, unknown>

  error?: {
    message: string
    [key: string]: unknown
  }

  [key: string]: unknown
}

export interface PublishedAtInfo {
  original: string

  timestamp: number

  date: string

  readable: string

  compact: string

  ago: {
    years: number
    months: number
    weeks: number
    days: number
    hours: number
    minutes: number
    seconds: number
  }
}

export interface YouTubeChannelInfo {
  icon: string | null

  banner: string | null

  subscribers: {
    original: string
    count: number | null
    formatted: string
  } | null

  verified: boolean

  description: string | null

  links: string[]

  videoCount?: {
    original: string
    count: number | null
    formatted: string
  }

  featuredVideo?: {
    id: string
    url: string
    title: string | null
    description: string | null
  }
}

export interface ExternalLinks {
  spotify?: string | null
  spotifyId?: {
    type: string
    id: string
  }
  appleMusic?: string | null
  soundcloud?: string | null
  bandcamp?: string | null
  deezer?: string | null
  tidal?: string | null
  amazonMusic?: string | null
  youtubeMusic?: string | null
  website?: string | null
  other?: string[]
}

export interface VideoQuality {
  quality: string
  bitrate: number
  fps: number | null
  mimeType: string | null
  width: number | null
  height: number | null
  codec: string
  itag: number
  container: string | null
  averageBitrate: number | null
  contentLength: string | number | null
}

export interface AudioFormat {
  itag: number
  mimeType: string
  bitrate: number
  averageBitrate: number | null
  audioQuality: string | null
  audioSampleRate: string | null
  audioChannels: number | null
  codec: string
  container: string | null
  contentLength: string | number | null
  loudnessDb: number | null
}

export interface AudioTrack {
  id: string
  name: string
  isDefault: boolean
  isAutoDubbed: boolean
}

export interface CaptionTrack {
  languageCode: string
  name: string | undefined
  isTranslatable: boolean
  baseUrl: string
  kind: string | undefined
}

export type MakeRequestFn = (
  urlString: string,
  options: HttpRequestOptions,
  nodelink?: NodelinkRuntime
) => Promise<HttpRequestResult>

export interface ProxyEntry {
  url: string
  type: 'forward' | 'reverse'
  failures: number
  lastFailure: number
  activeRequests: number
  score: number
  latency: number
}

export type ProxySnapshot = ProxyEntry

export type RawProxyInput = string | { url: string; type?: string }

export interface YouTubeSourceConfig {
  proxies?: RawProxyInput[]
  clients: {
    search: string[]
    resolve?: string[]
    playback: string[]
  }
  fallbackSources?: string[]
  maxSearchResults?: number
  maxAlbumPlaylistLength?: number
  enableHoloTracks?: boolean
  resolveExternalLinks?: boolean
  fetchChannelInfo?: boolean
  mirrorOfficialAlbums?: boolean
  [key: string]: unknown
}

export interface CancelSignal {
  aborted: boolean
}

export interface TrackUrlData {
  url?: string
  protocol?: string | null
  format?: string | null
  hlsUrl?: string | null
  formats?: FormatEntry[]
  itag?: number
  additionalData?: Record<string, unknown>
  newTrack?: { info: TrackInfo }
  exception?: {
    message: string
    severity: string
    cause?: string
    status?: number
  }
  [key: string]: unknown
}

export interface FormatEntry {
  itag: number
  mimeType?: string
  bitrate?: number
  audioTrackId?: string
  [key: string]: unknown
}

export interface StreamResult {
  stream?: Readable & {
    responseStream?: Readable
    _sabrStream?: unknown
    beginSeekHandoff?: () => Promise<unknown>
    cancelSeekHandoff?: () => void
    destroy: (err?: Error) => void
  }
  type?: string
  exception?: {
    message: string
    severity: string
    cause?: string
  }
}

export interface TrackUrlAdditionalData {
  contentLength?: number | null
  proxy?: ProxySnapshot
  accessToken?: string
  visitorData?: string
  serverAbrStreamingUrl?: string
  videoPlaybackUstreamerConfig?: string | Uint8Array
  poToken?: string | Uint8Array
  clientInfo?: ClientInfoMsg
  formats?: FormatEntry[]
  itag?: number
  startTime?: number
  positionCallback?: (positionMs: number) => void
  playbackPaused?: () => boolean
  previousSession?: PreviousSessionState
  streamKey?: string | symbol
  userAgent?: string
  playbackCookie?: string | Uint8Array
  client?: string
  [key: string]: unknown
}

// biome-ignore lint/suspicious/noExplicitAny: intentional loose type for JS client classes
export type ClientClassMap = Record<string, new (...args: any[]) => any>
