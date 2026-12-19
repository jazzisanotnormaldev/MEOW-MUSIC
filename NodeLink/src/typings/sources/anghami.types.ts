
import type { TrackData, TrackInfo } from './source.types.ts'

export interface AnghamiSourceConfig {
  enabled?: boolean
  cookies?: string
}

export type AnghamiRecord = Record<string, unknown>

export interface AnghamiTrackPayload extends AnghamiRecord {
  id?: string | number
  title?: string
  name?: string
  artist?: string
  artistName?: string
  duration?: string | number
  coverArt?: string
  AlbumArt?: string
  cover?: string
}

export interface AnghamiSection {
  type?: string
  group?: string
  data?: AnghamiTrackPayload[]
}

export interface AnghamiSearchResponse extends AnghamiRecord {
  sections?: AnghamiSection[]
}

export interface AnghamiSongResponse extends AnghamiTrackPayload {
  status?: string
}

export interface AnghamiMetaBlock extends AnghamiRecord {
  title?: string
  name?: string
  songorder?: string
  songs?: Record<string, unknown>
  _attributes?: AnghamiRecord
}

export interface AnghamiCollectionResponse extends AnghamiRecord {
  error?: unknown
  title?: string
  name?: string
  songorder?: string
  songbuffers?: string[]
  sections?: AnghamiSection[]
  data?: AnghamiTrackPayload[]
  playlist?: AnghamiMetaBlock
  album?: AnghamiMetaBlock
  songs?: Record<string, unknown>
  _attributes?: AnghamiRecord
}

export interface AnghamiArtistResponse extends AnghamiRecord {
  name?: string
  title?: string
  sections?: AnghamiSection[]
  data?: AnghamiTrackPayload[]
}

export type AnghamiResolveType = 'song' | 'album' | 'playlist' | 'artist'

export interface AnghamiDecodedSong {
  id: string
  title: string
  album: string
  albumID: string
  artist: string
  artistID: string
  track: number
  year: string
  duration: number
  coverArt: string
  genre: string
  keywords: string[]
  description: string
  playervideo: string
  videoid: string
  thumbnailid: string
  ArtistArt?: string
  artistType: number
  artistGender: number
}

export interface AnghamiSongBatchResponse {
  response: Record<string, AnghamiDecodedSong>
  takendownSongIds: string[]
  missingSongIds: string[]
}

export type AnghamiTrackData = TrackData

export interface AnghamiTrackInfo extends TrackInfo {
  sourceName: 'anghami'
}
