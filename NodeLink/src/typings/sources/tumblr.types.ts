import type {
  SourceManager,
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export interface TumblrUrlInfo {
  blog: string

  id: string
}

export interface TumblrMediaContent {
  type?: string

  url?: string

  media?: {
    url?: string
  }
}

export interface TumblrPostObject {
  objectType?: string

  idString?: string

  id?: string | number

  blogName?: string

  duration?: number

  summary?: string

  postUrl?: string

  poster?: Array<{ url?: string }>

  thumbnail?: string

  content?: TumblrMediaContent[]
}

export interface TumblrInitialState {
  PeeprRoute?: {
    initialTimeline?: {
      objects?: TumblrPostObject[]
    }
  }
}

export interface TumblrPluginInfo {
  directUrl: string
}

export interface TumblrTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: TumblrPluginInfo
}

export type TumblrResolveResult =
  | { loadType: 'track'; data: TumblrTrackData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: { message: string; severity: string } }
  | SourceResult

export type TumblrDecodedTrack = TrackInfo & {
  pluginInfo?: Partial<TumblrPluginInfo>
}

export type TumblrTrackUrlResult = TrackUrlResult & {
  protocol: 'https'
  format: 'mp3' | 'mp4'
}

export type TumblrLoadStreamResult =
  | TrackStreamResult
  | { exception: { message: string; severity: string } }

export interface TumblrNodeLinkContext extends WorkerNodeLink {
  sources: SourceManager
}
