import type { SourceConfigBase } from '../config/config.types.ts'
import type {
  SourceManager,
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export type NeteaseSearchType = 'track' | 'album' | 'artist' | 'playlist'

export interface NeteaseArtist {
  id?: number | string

  name?: string
}

export interface NeteaseAlbum {
  id?: number | string

  name?: string

  picUrl?: string

  artist?: NeteaseArtist
}

export interface NeteaseCreator {
  nickname?: string
}

export interface NeteaseSearchPlaylist {
  id?: number | string

  name?: string

  creator?: NeteaseCreator
}

export interface NeteaseSearchAlbum {
  id?: number | string

  name?: string

  artist?: NeteaseArtist
}

export interface NeteaseSearchArtist {
  id?: number | string

  name?: string
}

export interface NeteaseSong {
  id?: number | string

  name?: string

  duration?: number

  dt?: number

  artists?: NeteaseArtist[]

  ar?: NeteaseArtist[]

  artist?: NeteaseArtist

  album?: NeteaseAlbum

  al?: NeteaseAlbum
}

export interface NeteaseSearchResultBlock {
  songs?: unknown[]

  albums?: NeteaseSearchAlbum[]

  artists?: NeteaseSearchArtist[]

  playlists?: NeteaseSearchPlaylist[]
}

export interface NeteaseSearchResponse {
  result?: NeteaseSearchResultBlock
}

export interface NeteaseSongDetailResponse {
  songs?: unknown[]
}

export interface NeteaseAlbumResponse {
  album?: NeteaseAlbum

  songs?: unknown[]
}

export interface NeteasePlaylistDetails {
  name?: string

  tracks?: unknown[]
}

export interface NeteasePlaylistResponse {
  result?: NeteasePlaylistDetails

  playlist?: NeteasePlaylistDetails
}

export interface NeteaseArtistResponse {
  artist?: NeteaseArtist

  hotSongs?: unknown[]
}

export interface NeteasePluginInfo {
  [key: string]: unknown

  neteaseId?: string

  type?: string
}

export interface NeteaseTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: NeteasePluginInfo
}

export interface NeteasePlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo: Record<string, unknown>

  tracks: NeteaseTrackData[]
}

export interface NeteaseException {
  message: string

  severity: string
}

export type NeteaseSourceResult =
  | { loadType: 'track'; data: NeteaseTrackData }
  | { loadType: 'search'; data: NeteaseTrackData[] }
  | { loadType: 'playlist'; data: NeteasePlaylistData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; exception: NeteaseException }

export interface NeteaseDecodedTrack extends TrackInfo {
  pluginInfo?: NeteasePluginInfo
}

export type NeteaseTrackUrlResult =
  | TrackUrlResult
  | { exception: NeteaseException }

export type NeteaseLoadStreamResult =
  | TrackStreamResult
  | { exception: NeteaseException }

export interface NeteaseSourceOptions extends Partial<SourceConfigBase> {}

export interface NeteaseSourceManager extends SourceManager {
  searchWithDefault: (query: string) => Promise<SourceResult>
}

export interface NeteaseNodeLinkContext extends WorkerNodeLink {
  options: WorkerNodeLink['options'] & {
    maxSearchResults?: number
    sources?: WorkerNodeLink['options']['sources'] & {
      netease?: NeteaseSourceOptions
    }
  }

  sources: NeteaseSourceManager
}
