import type { JioSaavnSourceConfig } from '../config/config.types.ts'
import type { HttpProxyConfig } from '../utils.types.ts'
import type {
  SourceManager,
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from './source.types.ts'

export type JioSaavnApiPrimitive = string | number | boolean

export type JioSaavnApiParams = Record<string, JioSaavnApiPrimitive>

export interface JioSaavnArtist {
  name?: string
}

export interface JioSaavnArtistMap {
  primary_artists?: JioSaavnArtist[]

  artists?: JioSaavnArtist[]
}

export interface JioSaavnMoreInfo {
  duration?: string | number

  artistMap?: JioSaavnArtistMap

  music?: string
}

export interface JioSaavnSongPayload {
  id?: string | number

  title?: string

  song?: string

  perma_url?: string

  duration?: string | number

  more_info?: JioSaavnMoreInfo

  primary_artists?: string

  singers?: string

  image?: string

  encrypted_media_url?: string

  '320kbps'?: string | boolean

  primary_artists_id?: string
}

export interface JioSaavnSearchResponse {
  results?: unknown[]
}

export interface JioSaavnStationCreateResponse {
  stationid?: string
}

export interface JioSaavnStationSongItem {
  song?: unknown
}

export interface JioSaavnStationSongResponse {
  error?: unknown

  [key: string]: unknown
}

export interface JioSaavnSongDetailsResponse {
  songs?: unknown[]

  [key: string]: unknown
}

export interface JioSaavnWebApiGetResponse {
  songs?: unknown[]

  list?: unknown[]

  topSongs?: unknown[]

  title?: string

  name?: string
}

export type JioSaavnUrlType =
  | 'album'
  | 'featured'
  | 'song'
  | 's/playlist'
  | 'artist'

export interface JioSaavnResolveGroups {
  type?: JioSaavnUrlType

  id?: string
}

export interface JioSaavnSourceOptions extends Partial<JioSaavnSourceConfig> {
  proxy?: HttpProxyConfig
}

export interface JioSaavnSourceManager extends SourceManager {
  searchWithDefault: (query: string) => Promise<SourceResult>
}

export interface JioSaavnNodeLinkContext extends WorkerNodeLink {
  options: WorkerNodeLink['options'] & {
    sources?: WorkerNodeLink['options']['sources'] & {
      jiosaavn?: JioSaavnSourceOptions
    }
  }

  sources: JioSaavnSourceManager
}

export interface JioSaavnTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: Record<string, unknown>
}

export interface JioSaavnPlaylistData {
  info: {
    name: string

    selectedTrack: number
  }

  pluginInfo?: {
    type?: string
    totalTracks?: number | null
    isPartial?: boolean
    [key: string]: unknown
  }

  tracks: JioSaavnTrackData[]
}

export interface JioSaavnException {
  message: string

  severity: string
}

export type JioSaavnSourceResult =
  | { loadType: 'track'; data: JioSaavnTrackData }
  | { loadType: 'search'; data: JioSaavnTrackData[] }
  | { loadType: 'playlist'; data: JioSaavnPlaylistData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; exception: JioSaavnException }

export interface JioSaavnDecodedTrack extends TrackInfo {}

export type JioSaavnTrackUrlResult =
  | TrackUrlResult
  | { exception: JioSaavnException }

export type JioSaavnLoadStreamResult =
  | TrackStreamResult
  | { exception: JioSaavnException }
