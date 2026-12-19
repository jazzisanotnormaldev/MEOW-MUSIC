
import type {
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export interface VimeoOembedResponse {
  title?: string
  author_name?: string
  duration?: number
  thumbnail_url?: string
  width?: number
  height?: number
  description?: string
  author_url?: string
  provider_name?: string
  provider_url?: string
  html?: string
}

export interface VimeoApiV2Video {
  id?: number
  title?: string
  user_name?: string
  duration?: number
  thumbnail_large?: string
  thumbnail_medium?: string
  thumbnail_small?: string
  description?: string
  stats_number_of_likes?: number
  stats_number_of_plays?: number
  upload_date?: string
}

export interface VimeoVideoMetadata {
  title: string
  author: string
  durationMs: number
  artworkUrl: string | null
}

export interface VimeoPlaylistSegment {
  url?: string
  start?: number
  end?: number
  size?: number
}

export interface VimeoAudioTrack {
  codecs?: string
  format?: string
  avg_bitrate?: number
  bitrate?: number
  sample_rate?: number
  audio_sample_rate?: number
  duration?: number
  base_url?: string
  init_segment?: string | null
  segments?: VimeoPlaylistSegment[]
}

export interface VimeoVideoTrack {
  codecs?: string
  format?: string
  avg_bitrate?: number
  bitrate?: number
  duration?: number
  base_url?: string
  init_segment?: string | null
  segments?: VimeoPlaylistSegment[]
  height?: number
}

export interface VimeoPlaylist {
  clip_id?: number | string
  base_url?: string
  audio?: VimeoAudioTrack[]
  video?: VimeoVideoTrack[]
}

export interface VimeoCdnConfig {
  url?: string
  avc_url?: string
  origin?: string
}

export interface VimeoHlsFile {
  cdns?: Record<string, VimeoCdnConfig>
  default_cdn?: string
}

export interface VimeoDashFile {
  cdns?: Record<string, VimeoCdnConfig>
  default_cdn?: string
}

export interface VimeoProgressiveFile {
  url?: string
  quality?: string
  height?: number
  width?: number
  mime?: string
  cdn?: string
  filesize?: number
}

export interface VimeoConfigFiles {
  hls?: VimeoHlsFile
  dash?: VimeoDashFile
  progressive?: VimeoProgressiveFile[]
}

export interface VimeoConfig {
  request?: {
    files?: VimeoConfigFiles
  }
  video?: {
    files?: VimeoConfigFiles
  }
  files?: VimeoConfigFiles
  clip?: {
    files?: VimeoConfigFiles
  }
  config?: VimeoConfig
  player?: {
    config?: VimeoConfig
  }
  data?: {
    config?: VimeoConfig
  }
}

export interface VimeoPlaylistData {
  playlistUrl: string
  basePath: string
  trackPath: string
  initSegment: string | null
  segments: VimeoPlaylistSegment[]
  duration?: number
  bitrate?: number
  codecs?: string
  sampleRate?: number
  clipId?: number | string
  isDashFormat?: boolean
  streamType?: 'fmp4' | 'mp4'
}

export interface VimeoProgressiveResult {
  url: string
  protocol: 'https'
  format: 'mp4'
  additionalData: {
    source: string
    quality?: string
    height: number
  }
}

export interface VimeoSegmentedResult {
  url: string
  protocol: 'segmented' | 'hls' | 'https'
  format: 'fmp4' | 'mp4' | 'mpegts'
  playlistData?: VimeoPlaylistData
  additionalData: {
    source: string
    bitrate?: number
    codecs?: string
    segments?: number
    sampleRate?: number
    format?: string
  }
}

export interface VimeoHlsResult {
  url: string
  protocol: 'hls'
  format: 'mpegts'
  additionalData: {
    source: string
  }
}

export type VimeoStreamResult =
  | VimeoProgressiveResult
  | VimeoSegmentedResult
  | VimeoHlsResult

export interface VimeoHandoffEntry {
  value: VimeoSegmentedResult
  expiresAt: number
}

export interface VimeoUserData {
  vimeo: {
    h: string
  }
}

export interface VimeoDecodedTrack extends TrackInfo {
  userData?: VimeoUserData
}

export type VimeoTrackUrlResult = VimeoStreamResult & TrackUrlResult

export type VimeoLoadStreamResult = TrackStreamResult

export interface VimeoErrorPayload {
  message: string
  severity: 'common' | 'suspicious' | 'fault'
  cause?: string
}

export type VimeoResolveResult =
  | {
      loadType: 'track'
      data: {
        encoded: string
        info: TrackInfo
        pluginInfo: Record<string, unknown>
      }
    }
  | { loadType: 'empty'; data: Record<string, never> }
  | SourceResult

export interface VimeoSourceState {
  nodelink: VimeoNodeLinkContext
  config: VimeoNodeLinkContext['options']
  searchTerms: string[]
  patterns: RegExp[]
  priority: number
}

export interface VimeoNodeLinkContext extends WorkerNodeLink {
  routePlanner?: {
    getIP?: () => string | null | undefined
  }
}
