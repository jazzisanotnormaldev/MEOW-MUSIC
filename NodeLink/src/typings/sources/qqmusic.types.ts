import type { Readable } from 'node:stream'
import type { HttpProxyConfig } from '../utils.types.ts'

export interface QQMusicConfig {
  enabled: boolean

  cookie?: string

  uin?: string | number

  qmKeyst?: string

  proxy?: HttpProxyConfig
}

export interface QQMusicSinger {
  id?: number
  mid?: string
  name?: string
  title?: string
}

export interface QQMusicAlbum {
  id?: number
  mid?: string
  name?: string
  title?: string
  subtitle?: string
  time_public?: string
}

export interface QQMusicFile {
  media_mid?: string
  size_128mp3?: number
  size_320mp3?: number
  size_flac?: number
  strMediaMid?: string
}

export interface QQMusicSongInfo {
  id?: number
  mid?: string
  name?: string
  title?: string
  singer?: QQMusicSinger[]
  album?: QQMusicAlbum
  interval?: number
  file?: QQMusicFile
  url?: string
}

export interface QQMusicSongDetailResponse {
  code: number
  data?: {
    track_info?: QQMusicSongInfo
  }
}

export interface QQMusicVkeyItem {
  songmid: string
  filename: string
  purl: string
  vkey?: string
  result?: number
}

export interface QQMusicVkeyResponse {
  code: number
  data?: {
    sip?: string[]
    midurlinfo?: QQMusicVkeyItem[]
  }
}

export interface QQMusicLyricResponse {
  code: number
  data?: {
    lyric?: string
    trans?: string
  }
}

export interface QQMusicSearchItem {
  id?: number
  mid?: string
  name?: string
  title?: string
  singer?: QQMusicSinger[]
  album?: QQMusicAlbum
  interval?: number
  file?: QQMusicFile
}

export interface QQMusicSearchResponse {
  code: number
  data?: {
    song?: {
      list?: QQMusicSearchItem[]
      totalnum?: number
      curpage?: number
    }
  }
}

export interface QQMusicSongLegacy {
  songid?: number
  songmid: string
  songname: string
  albumid?: number
  albummid?: string
  albumname?: string
  albumdesc?: string
  interval: number
  singer?: Array<{
    id?: number
    mid?: string
    name: string
  }>
  strMediaMid?: string
}

export interface QQMusicAlbumApiResponse {
  code: number
  data?: {
    name: string
    mid: string
    desc?: string
    list?: QQMusicSongLegacy[]
  }
}

export interface QQMusicPlaylistApiResponse {
  code: number
  cdlist?: Array<{
    dissname: string
    disstid: string
    desc?: string
    logo?: string
    songlist?: QQMusicSongLegacy[]
  }>
}

export interface QQMusicToplistApiResponse {
  code: number
  topinfo?: {
    ListName: string
    info?: string
  }
  songlist?: Array<{
    data: QQMusicSongLegacy
  }>
}

export interface QQMusicSingerDetailApiResponse {
  code: number
  data?: {
    singer_info?: {
      name: string
      mid: string
    }
    songlist?: Array<{
      mid: string
      name?: string
      title?: string
      interval?: number
      singer?: QQMusicSinger[]
      album?: QQMusicAlbum
    }>
  }
}

export interface QQMusicParsedUrl {
  type: 'song' | 'album' | 'playlist' | 'toplist' | 'singer'
  id: string
}

export interface QQMusicDecodedTrack {
  identifier: string
  title: string
  author: string
  length: number
  uri: string
  artworkUrl: string | null
  isrc: string | null
  sourceName: string
}

export type QQMusicLoadStreamResult =
  | {
      stream: Readable
      type: string
    }
  | {
      exception: {
        message: string
        severity: 'common' | 'suspicious' | 'fault'
      }
    }
