
import type { Readable } from 'node:stream'
import type {
  PlaylistData,
  SourceResult,
  TrackCacheManager,
  TrackData,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export type SoundCloudSearchType =
  | 'tracks'
  | 'users'
  | 'albums'
  | 'playlists'
  | 'all'

export const SEARCH_TYPE_MAP: Record<string, SoundCloudSearchType> = {
  track: 'tracks',
  tracks: 'tracks',
  sounds: 'tracks',
  sound: 'tracks',
  user: 'users',
  users: 'users',
  people: 'users',
  artist: 'users',
  artists: 'users',
  album: 'albums',
  albums: 'albums',
  playlist: 'playlists',
  playlists: 'playlists',
  set: 'playlists',
  sets: 'playlists',
  all: 'all',
  everything: 'all'
}

export interface SoundCloudApiTranscodingFormat {
  protocol?: 'progressive' | 'hls' | 'cbc-encrypted-hls' | 'ctr-encrypted-hls'

  mime_type?: string
}

export interface SoundCloudApiTranscoding {
  url?: string

  format?: SoundCloudApiTranscodingFormat

  quality?: 'sq' | 'hq'

  preset?: string

  snipped?: boolean

  duration?: number
}

export interface SoundCloudApiMedia {
  transcodings?: SoundCloudApiTranscoding[]
}

export interface SoundCloudApiPublisherMetadata {
  isrc?: string

  publisher?: string

  [key: string]: unknown
}

export interface SoundCloudApiUser {
  id?: number

  username?: string

  full_name?: string

  permalink_url?: string

  avatar_url?: string | null

  banner_url?: string | null

  description?: string

  followers_count?: number

  followings_count?: number

  track_count?: number

  playlist_count?: number

  verified?: boolean

  kind?: 'user'

  [key: string]: unknown
}

export interface SoundCloudApiTrack {
  id?: number

  title?: string

  duration?: number

  permalink_url?: string

  artwork_url?: string | null

  user?: SoundCloudApiUser

  media?: SoundCloudApiMedia

  publisher_metadata?: SoundCloudApiPublisherMetadata

  description?: string

  genre?: string

  tag_list?: string | string[]

  playback_count?: number

  download_count?: number

  likes_count?: number

  comment_count?: number

  downloadable?: boolean

  commentable?: boolean

  created_at?: string

  last_modified?: string

  license?: string

  waveform_url?: string

  bpm?: number

  key?: string

  kind?: 'track'

  hls_aac_160_url?: string

  hls_aac_96_url?: string

  preview_url?: string

  snippet?: boolean

  policy?: SoundCloudPolicy

  [key: string]: unknown
}

export type SoundCloudPolicy = 'ALLOW' | 'BLOCK' | 'MONETIZE' | 'SNIP' | string

export type SoundCloudPlaybackMode = 'FULL' | 'PARTIAL' | 'BLOCK'

export interface SoundCloudTrackPluginInfo {
  policy?: SoundCloudPolicy

  playback?: SoundCloudPlaybackMode

  [key: string]: unknown
}

export interface SoundCloudApiPlaylist {
  id?: number

  title?: string

  permalink_url?: string

  artwork_url?: string | null

  user?: SoundCloudApiUser

  description?: string

  track_count?: number

  duration?: number

  tracks?: Array<SoundCloudApiTrack | { id: number }>

  is_album?: boolean

  album_type?: string

  likes_count?: number

  created_at?: string

  last_modified?: string

  public?: boolean

  kind?: 'playlist'

  genre?: string

  tag_list?: string | string[]

  [key: string]: unknown
}

export type SoundCloudApiSearchItem =
  | SoundCloudApiTrack
  | SoundCloudApiUser
  | SoundCloudApiPlaylist

export interface SoundCloudApiSearchResponse {
  collection?: SoundCloudApiSearchItem[]

  total_results?: number

  next_href?: string

  facet_results?: Record<string, unknown>

  [key: string]: unknown
}

export type SoundCloudApiResolveResponse =
  | SoundCloudApiTrack
  | SoundCloudApiPlaylist

export type SoundCloudApiBatchTracksResponse = SoundCloudApiTrack[]

export interface SoundCloudUserPluginInfo extends Record<string, unknown> {
  type: 'user'

  followers?: number

  trackCount?: number
}

export interface SoundCloudAlbumPluginInfo extends Record<string, unknown> {
  type: 'album'

  trackCount?: number
}

export interface SoundCloudPlaylistPluginInfo extends Record<string, unknown> {
  type: 'playlist'

  trackCount?: number
}

export type SoundCloudPluginInfo =
  | SoundCloudUserPluginInfo
  | SoundCloudAlbumPluginInfo
  | SoundCloudPlaylistPluginInfo
  | Record<string, never>

export interface SoundCloudTrackData extends TrackData {
  pluginInfo: SoundCloudPluginInfo
}

export interface SoundCloudPlaylistData extends PlaylistData {
  tracks: SoundCloudTrackData[]
}

export interface SoundCloudParsedSearch {
  type: SoundCloudSearchType

  query: string
}

export interface SoundCloudStreamUrlResult extends TrackUrlResult {
  url?: string

  protocol?: string

  format?: string | Record<string, unknown>

  additionalData?: {
    format?: string

    [key: string]: unknown
  }
}

export interface SoundCloudStreamResult extends TrackStreamResult {
  stream?: Readable

  type?: string
}

export interface SoundCloudSourceOptions {
  clientId?: string

  maxSearchResults?: number

  maxAlbumPlaylistLength?: number

  [key: string]: unknown
}

export interface SoundCloudNodeLinkContext extends WorkerNodeLink {
  options: WorkerNodeLink['options'] & {
    maxSearchResults?: number

    maxAlbumPlaylistLength?: number

    sources?: {
      soundcloud?: SoundCloudSourceOptions
      [key: string]: unknown
    }
  }

  credentialManager: NonNullable<WorkerNodeLink['credentialManager']>

  trackCacheManager: TrackCacheManager

  routePlanner?: WorkerNodeLink['routePlanner']
}

export interface SoundCloudErrorPayload {
  message: string

  severity: 'common' | 'suspicious' | 'fault'

  cause?: string
}

export interface SoundCloudCachedUrlResult {
  url: string

  protocol: 'progressive' | 'hls'

  format: 'mp3' | 'm4a' | 'aac_hls' | 'opus' | 'arbitrary'

  additionalData?: {
    format?: string
    [key: string]: unknown
  }
}

export type SoundCloudSourceResult =
  | { loadType: 'track'; data: SoundCloudTrackData }
  | { loadType: 'search'; data: SoundCloudTrackData[] }
  | { loadType: 'playlist'; data: SoundCloudPlaylistData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: SoundCloudErrorPayload }
  | SourceResult

export interface SoundCloudTrackUrlGroups {
  slug?: string
}

export interface SoundCloudSearchUrlGroups {
  type?: 'sounds' | 'people' | 'albums' | 'sets'
}

export interface SoundCloudTranscodingCandidate {
  transcoding: SoundCloudApiTranscoding

  priority: number
}
