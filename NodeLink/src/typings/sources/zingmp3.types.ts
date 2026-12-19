import type { HttpProxyConfig } from '../utils.types.ts'
import type { TrackInfo, TrackStreamResult } from './source.types.ts'

export interface ZingMp3Config {
  enabled: boolean

  vietnamIp?: string

  proxy?: HttpProxyConfig
}

export interface ZingMp3Artist {
  id?: string
  name?: string
  link?: string
  alias?: string
  thumbnail?: string
  thumbnailM?: string
  isOA?: boolean
  isOABrand?: boolean
  playlistId?: string
}

export interface ZingMp3Album {
  encodeId: string
  title: string
  thumbnail?: string
  thumbnailM?: string
  link?: string
  releaseDate?: string
  artistsNames?: string
}

export interface ZingMp3SongData {
  encodeId: string
  title: string
  alias?: string
  isOffical?: boolean
  username?: string
  artistsNames?: string
  artists?: ZingMp3Artist[]
  isWorldWide?: boolean
  thumbnailM?: string
  thumbnail?: string
  link?: string
  duration?: number
  releaseDate?: number
  album?: ZingMp3Album
  streamingStatus?: number
  allowAudioAds?: boolean
  hasLyric?: boolean
  [key: string]: unknown
}

export interface ZingMp3PlaylistData {
  encodeId: string
  title: string
  thumbnail?: string
  thumbnailM?: string
  link?: string
  artistsNames?: string
  song?: {
    items?: ZingMp3SongData[]
    total?: number
  }
  [key: string]: unknown
}

export interface ZingMp3SearchData {
  artists?: ZingMp3Artist[]
  songs?: ZingMp3SongData[]
  playlists?: ZingMp3PlaylistData[]
  videos?: unknown[]
  [key: string]: unknown
}

export interface ZingMp3StreamingData {
  '128'?: string
  '320'?: string
  [quality: string]: string | undefined
}

export interface ZingMp3LyricWord {
  startTime: number
  endTime: number
  data: string
}

export interface ZingMp3LyricSentence {
  words: ZingMp3LyricWord[]
}

export interface ZingMp3LyricData {
  file?: string
  sentences?: ZingMp3LyricSentence[]
  [key: string]: unknown
}

export interface ZingMp3ApiResponse<T> {
  err: number
  msg: string
  data?: T
  timestamp?: number
  url?: string
}

export interface ZingMp3DecodedTrack extends TrackInfo {
  format?: string
}

export type ZingMp3LoadStreamResult = TrackStreamResult

export type ZingMp3UrlType = 'song' | 'playlist' | 'album' | 'video'

export interface ZingMp3ParsedUrl {
  type: ZingMp3UrlType
  id: string
}
