
import type { BestMatchCandidate } from '../utils.types.ts'
import type {
  CredentialManager,
  SourceManager,
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export interface InstagramApiConfig {
  apiUrl: string

  audioApiUrl: string

  csrfToken: string | null

  igAppId: string | null

  fbLsd: string | null

  jazoest: string
}

export interface InstagramCachedConfig {
  csrfToken: string
  igAppId: string
  fbLsd: string
}

export interface InstagramPostMedia {
  video_versions?: Array<{ url?: string }>
  image_versions2?: { candidates?: Array<{ url?: string }> }
  user?: { username?: string }
  caption?: { text?: string }
  video_dash_manifest?: string
  carousel_media?: InstagramPostMedia[]
}

export interface InstagramUrlInfo {
  id: string | null

  error: string | null

  type: 'post' | 'audio' | null

  pathSegment?: 'p' | 'reel'
}

export interface InstagramOgAudioMetadata {
  author: string

  title: string

  thumbnail: string

  length: number

  isStream: boolean

  isSeekable: boolean

  description: string

  searchQuery: string
}

export interface InstagramParsedOgMetadata {
  author: string | null

  title: string | null

  searchQuery: string
}

export interface InstagramRawTrackData {
  videoUrl: string

  author: string

  length: number

  thumbnail: string

  title: string

  isStream: boolean

  isSeekable: boolean

  description?: string
}

export interface InstagramPluginInfo extends Record<string, unknown> {
  description: string | null
}

export interface InstagramTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: InstagramPluginInfo
}

export interface InstagramMirrorCandidateInfo {
  title?: string

  author?: string
}

export interface InstagramFetchResult {
  data: InstagramRawTrackData | null

  exception: {
    message: string
    severity: string
    cause?: string
  } | null
}

export interface InstagramOgFetchResult {
  data: InstagramRawTrackData | null
  exception: {
    message: string
    severity: string
  } | null
}

export type InstagramDecodedTrack = TrackInfo & {
  pluginInfo?: Partial<InstagramPluginInfo>
}

export type InstagramTrackUrlResult = TrackUrlResult & {
  protocol: 'https' | 'http'
  format: 'mp4'
}

export type InstagramLoadStreamResult =
  | TrackStreamResult
  | { exception: { message: string; severity: string; cause?: string } }

export type InstagramResolveResult =
  | { loadType: 'track'; data: InstagramTrackData }
  | { loadType: 'empty'; data: Record<string, never> }
  | SourceResult

export type InstagramMirrorResult =
  | (TrackUrlResult & {
      newTrack: BestMatchCandidate & { info: TrackInfo }
    })
  | {
      exception: {
        message: string
        severity: string
      }
    }

export interface InstagramNodeLinkContext extends WorkerNodeLink {
  sources: SourceManager

  credentialManager: CredentialManager
}

export interface InstagramMirrorTrackResult {
  info: TrackInfo

  exception?: never
}
