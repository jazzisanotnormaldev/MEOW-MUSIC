
import type { HttpProxyConfig } from '../utils.types.ts'
import type {
  LiveChatPollResult,
  SourceResult,
  WorkerNodeLink
} from './source.types.ts'
import type {
  IOAuth,
  ProxySnapshot,
  YouTubeClientContext,
  YouTubeContext
} from './youtube.types.ts'

export interface YouTubeClientConfig {
  nodelink: WorkerNodeLink
  oauth: IOAuth | null
}

export interface YouTubeSearchCapableClient {
  search(
    query: string,
    type: string,
    context: YouTubeContext
  ): Promise<SourceResult>
}

export interface YouTubeClientRegistry {
  clients?: Record<string, YouTubeSearchCapableClient | undefined>
}

export interface YouTubeSourceProxyRuntime {
  getProxy?: (rotate?: boolean) => ProxySnapshot | undefined

  reportProxyStatus?: (
    proxy: ProxySnapshot | undefined,
    success: boolean,
    status: number,
    latency?: number
  ) => void
}

export interface YouTubeCipherConfig {
  url?: string
  token?: string
}

export interface YouTubeCipherServiceResponse {
  sts?: string
  resolved_url?: string
  message?: string
}

export interface YouTubeOAuthCredentialManager {
  get(key: string): string | null | undefined

  set(key: string, value: string, ttlMs: number): void
}

export interface YouTubeOAuthClientSetting {
  refreshToken?: string | string[]
}

export interface YouTubeOAuthRuntime {
  options: {
    sources?: {
      youtube?: {
        clients?: {
          settings?: Record<string, YouTubeOAuthClientSetting | undefined>
        }
      }
    }
  }
  credentialManager?: YouTubeOAuthCredentialManager
}

export interface YouTubeOAuthTokenResponse {
  access_token?: string
  expires_in?: number
  refresh_token?: string
  error?: string
  error_description?: string
}

export interface YouTubeOAuthDeviceCodeResponse {
  device_code?: string
  user_code?: string
  verification_url?: string
  interval?: number
  error?: string
  error_description?: string
}

export interface YouTubeLiveChatSource {
  getProxy: () => HttpProxyConfig | undefined

  getContext: () => YouTubeContext
}

export interface YouTubeLiveChatSocket {
  readyState: number
  close(code?: number, reason?: string): void
  on(event: string, listener: (...args: unknown[]) => void): void
  send(data: string): void
}

export interface YouTubeLiveChatMessageRun {
  text?: string
}

export interface YouTubeLiveChatMessageRenderer {
  id?: string
  timestampUsec?: string
  authorExternalChannelId?: string
  authorName?: { simpleText?: string }
  headerPrimaryText?: { runs?: YouTubeLiveChatMessageRun[] }
  authorPhoto?: { thumbnails?: Array<{ url?: string }> }
  authorBadges?: Array<{
    liveChatAuthorBadgeRenderer?: { tooltip?: string }
  }>
  message?: { runs?: YouTubeLiveChatMessageRun[] }
  headerSubtext?: {
    simpleText?: string
    runs?: YouTubeLiveChatMessageRun[]
  }
  purchaseAmountText?: { simpleText?: string }
}

export interface YouTubeLiveChatContinuationData {
  continuation?: string
  timeoutMs?: number
}

export interface YouTubeLiveChatContinuation {
  actions?: Array<Record<string, unknown>>
  continuations?: Array<{
    invalidationContinuationData?: YouTubeLiveChatContinuationData
    timedContinuationData?: YouTubeLiveChatContinuationData
  }>
}

export interface YouTubeLiveChatNextResponse {
  contents?: {
    twoColumnWatchNextResults?: {
      conversationBar?: {
        liveChatRenderer?: {
          continuations?: Array<{
            reloadContinuationData?: { continuation?: string }
          }>
        }
      }
    }
  }
  responseContext?: {
    serviceTrackingParams?: Array<{
      serviceInfo?: Array<{ value?: string }>
    }>
  }
}

export interface YouTubeLiveChatPollResponse {
  continuationContents?: {
    liveChatContinuation?: YouTubeLiveChatContinuation
  }
}

export interface YouTubeLiveChatConnection {
  poll: () => Promise<LiveChatPollResult | null>
}

export interface PoTokenManager {
  generate(
    videoId: string,
    existingVisitorData?: string | null
  ): Promise<{ poToken: string | null; visitorData: string }>
}

export interface Chapter {
  title: string
  startTime: number
  thumbnails: Array<{
    url: string
    width?: number
    height?: number
    [key: string]: unknown
  }>
  duration?: number
  endTime?: number
}

export interface YouTubeSearchResponse {
  error?: {
    message: string
    [key: string]: unknown
  }
  contents?: {
    sectionListRenderer?: {
      contents?: YouTubeSearchSection[]
    }
    twoColumnSearchResultsRenderer?: {
      primaryContents?: {
        sectionListRenderer?: {
          contents?: YouTubeSearchSection[]
        }
      }
    }
    tabbedSearchResultsRenderer?: {
      tabs?: Array<{
        tabRenderer?: {
          content?: YouTubeSearchTabContent
        }
      }>
    }
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface YouTubeSearchSection {
  itemSectionRenderer?: {
    contents?: YouTubeSearchItem[]
    [key: string]: unknown
  }
  shelfRenderer?: {
    content?: {
      verticalListRenderer?: { items?: YouTubeSearchItem[] }
      richGridRenderer?: { contents?: YouTubeSearchItem[] }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  richShelfRenderer?: {
    content?: {
      verticalListRenderer?: { items?: YouTubeSearchItem[] }
      richGridRenderer?: { contents?: YouTubeSearchItem[] }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  musicShelfRenderer?: {
    contents?: YouTubeSearchItem[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface YouTubeSearchItem {
  videoRenderer?: Record<string, unknown>
  compactVideoRenderer?: Record<string, unknown>
  playlistRenderer?: Record<string, unknown>
  compactPlaylistRenderer?: Record<string, unknown>
  channelRenderer?: Record<string, unknown>
  richItemRenderer?: {
    content?: YouTubeSearchItem
    [key: string]: unknown
  }
  elementRenderer?: {
    newElement?: {
      type?: {
        componentType?: {
          model?: {
            compactChannelModel?: Record<string, unknown>
            compactPlaylistModel?: Record<string, unknown>
            [key: string]: unknown
          }
          [key: string]: unknown
        }
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  musicResponsiveListItemRenderer?: Record<string, unknown>
  musicTwoColumnItemRenderer?: Record<string, unknown>
  macroMarkersListItemRenderer?: Record<string, unknown>
  [key: string]: unknown
}

export interface YouTubeSearchTabContent {
  sectionListRenderer?: {
    contents?: YouTubeSearchSection[]
    [key: string]: unknown
  }
  musicSplitViewRenderer?: {
    mainContent?: {
      sectionListRenderer?: {
        contents?: YouTubeSearchSection[]
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface YouTubeNextResponse {
  error?: {
    message: string
    [key: string]: unknown
  }
  contents?: Record<string, unknown>
  [key: string]: unknown
}

export interface YouTubePlayerRequestBody {
  context: YouTubeClientContext
  videoId: string
  contentCheckOk?: boolean
  racyCheckOk?: boolean
  params?: string
  playbackContext?: Record<string, unknown>
  serializedThirdPartyEmbedConfig?: Record<string, unknown>
  serviceIntegrityDimensions?: {
    poToken: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface YouTubeNextRequestBody {
  context: YouTubeClientContext
  playlistId: string
  videoId?: string | null
  contentCheckOk?: boolean
  racyCheckOk?: boolean
  enablePersistentPlaylistPanel?: boolean
  isAudioOnly?: boolean
  [key: string]: unknown
}

export interface MacroMarkersListItemData {
  title?: {
    simpleText?: string
    runs?: Array<{ text: string }>
    [key: string]: unknown
  }
  timeDescription?: {
    simpleText?: string
    runs?: Array<{ text: string }>
    [key: string]: unknown
  }
  thumbnail?: {
    thumbnails?: Array<{
      url: string
      width?: number
      height?: number
      [key: string]: unknown
    }>
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface VideoRendererWithChapters {
  videoId?: string
  expandableMetadata?: {
    expandableMetadataRenderer?: {
      expandedContent?: {
        horizontalCardListRenderer?: {
          cards?: Array<{
            macroMarkersListItemRenderer?: MacroMarkersListItemData
            [key: string]: unknown
          }>
          [key: string]: unknown
        }
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  [key: string]: unknown
}
