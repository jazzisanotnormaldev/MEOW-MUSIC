import type {
  SourceResult,
  TrackCacheManager,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export interface MixcloudSearchUser {
  name?: string
}

export interface MixcloudSearchPictures {
  large?: string

  medium?: string
}

export interface MixcloudSearchItem {
  url?: string

  name?: string

  audio_length?: number

  user?: MixcloudSearchUser

  pictures?: MixcloudSearchPictures
}

export interface MixcloudSearchResponse {
  data?: MixcloudSearchItem[]
}

export interface MixcloudOwner {
  displayName?: string

  username?: string
}

export interface MixcloudPicture {
  url?: string
}

export interface MixcloudStreamInfo {
  hlsUrl?: string

  url?: string
}

export interface MixcloudTrackNode {
  audioLength?: number

  name?: string

  url?: string

  owner?: MixcloudOwner

  picture?: MixcloudPicture

  streamInfo?: MixcloudStreamInfo

  restrictedReason?: string
}

export interface MixcloudTrackLookupResponse {
  data?: {
    cloudcastLookup?: MixcloudTrackNode | null
  }
}

export interface MixcloudPageInfo {
  endCursor?: string | null

  hasNextPage?: boolean
}

export interface MixcloudPlaylistEdge {
  node?: {
    cloudcast?: MixcloudTrackNode | null
  }
}

export interface MixcloudPlaylistItems {
  edges?: MixcloudPlaylistEdge[]

  pageInfo?: MixcloudPageInfo
}

export interface MixcloudPlaylistLookup {
  name?: string

  items?: MixcloudPlaylistItems
}

export interface MixcloudPlaylistLookupResponse {
  data?: {
    playlistLookup?: MixcloudPlaylistLookup | null
  }
}

export type MixcloudUserCollectionType =
  | 'uploads'
  | 'favorites'
  | 'listens'
  | 'stream'

export interface MixcloudUserEdgeNode extends MixcloudTrackNode {}

export interface MixcloudUserCollection {
  edges?: Array<{
    node?: MixcloudUserEdgeNode
  }>

  pageInfo?: MixcloudPageInfo
}

export interface MixcloudUserLookup {
  displayName?: string

  uploads?: MixcloudUserCollection

  favorites?: MixcloudUserCollection

  listens?: MixcloudUserCollection

  stream?: MixcloudUserCollection
}

export interface MixcloudUserLookupResponse {
  data?: {
    userLookup?: MixcloudUserLookup | null
  }
}

export interface MixcloudPluginInfo {
  encryptedHls?: string

  encryptedUrl?: string
}

export interface MixcloudTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: MixcloudPluginInfo
}

export interface MixcloudLoadStreamAdditionalData {
  startTime?: number
}

export interface MixcloudSourceOptions {
  maxSearchResults?: number

  maxAlbumPlaylistLength?: number
}

export interface MixcloudNodeLinkContext extends WorkerNodeLink {
  options: WorkerNodeLink['options'] & MixcloudSourceOptions

  trackCacheManager: TrackCacheManager
}

export interface MixcloudDecodedTrack extends TrackInfo {
  pluginInfo?: MixcloudPluginInfo
}

export interface MixcloudCachedUrlResult extends TrackUrlResult {
  protocol: 'hls' | 'https'

  format: 'mpegts' | 'm4a'
}

export interface MixcloudErrorPayload {
  message: string

  severity: string
}

export interface MixcloudPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  tracks: MixcloudTrackData[]
}

export type MixcloudSourceResult =
  | { loadType: 'track'; data: MixcloudTrackData }
  | { loadType: 'search'; data: MixcloudTrackData[] }
  | { loadType: 'playlist'; data: MixcloudPlaylistData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: MixcloudErrorPayload }
  | SourceResult

export type MixcloudLoadStreamResult =
  | TrackStreamResult
  | { exception: MixcloudErrorPayload }

export interface MixcloudTrackPatternGroups {
  user?: string

  slug?: string
}

export interface MixcloudPlaylistPatternGroups {
  user?: string

  playlist?: string
}

export interface MixcloudUserPatternGroups {
  id?: string

  type?: MixcloudUserCollectionType
}
