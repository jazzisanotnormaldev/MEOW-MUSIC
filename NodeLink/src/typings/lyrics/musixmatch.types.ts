
import type { HttpProxyConfig } from '../utils.types.ts'

export type { HttpProxyConfig }

export type MusixmatchProxyConfig = HttpProxyConfig | string

export interface MusixmatchConfig {
  enabled: boolean

  signatureSecret?: string

  proxy?: MusixmatchProxyConfig | MusixmatchProxyConfig[]
}

export interface LyricsConfig {
  musixmatch?: MusixmatchConfig
}

export interface NodelinkOptions {
  lyrics?: LyricsConfig
}

export interface CredentialManager {
  get: (key: string) => { value: string; expires: number } | null

  set: (
    key: string,
    value: { value: string; expires: number },
    ttl: number
  ) => void
}

export interface ProxySnapshotLike {
  target: {
    url: string
    protocol?: string
    username?: string
    password?: string
  }
}

export interface ProxyManagerLike {
  getBestProxy: (sourceName: string) => ProxySnapshotLike | undefined

  report?: (
    proxyUrl: string,
    success: boolean,
    statusCode: number,
    latencyMs?: number
  ) => void
}

export interface NodelinkInstanceForMusixmatch {
  options: NodelinkOptions

  credentialManager: CredentialManager

  proxyManager?: ProxyManagerLike
}

export interface MxmMessageHeader {
  status_code?: number

  hint?: string

  execute_time?: number
}

export interface MxmTokenBody {
  user_token?: string
}

export interface MxmTokenMessage {
  header?: MxmMessageHeader
  body?: MxmTokenBody
}

export interface MxmTokenResponse {
  message?: MxmTokenMessage
}

export interface MxmMusicGenre {
  music_genre_id?: number
  music_genre_parent_id?: number
  music_genre_name?: string
  music_genre_name_extended?: string
  music_genre_vanity?: string
}

export interface MxmMusicGenreItem {
  music_genre?: MxmMusicGenre
}

export interface MxmPrimaryGenres {
  music_genre_list?: MxmMusicGenreItem[]
}

export interface MxmTrack {
  track_id?: number

  track_name?: string

  track_rating?: number

  artist_name?: string

  album_name?: string

  album_id?: number

  commontrack_id?: number

  instrumental?: number

  has_lyrics?: number

  has_subtitles?: number

  has_richsync?: number

  track_share_url?: string

  track_edit_url?: string

  first_release_date?: string

  updated_time?: string

  primary_genres?: MxmPrimaryGenres
}

export interface MxmTrackItem {
  track?: MxmTrack
}

export interface MxmSearchBody {
  track_list?: MxmTrackItem[]
}

export interface MxmSearchMessage {
  header?: MxmMessageHeader
  body?: MxmSearchBody
}

export interface MxmSearchResponse {
  message?: MxmSearchMessage
}

export interface MxmLyrics {
  lyrics_id?: number
  can_edit?: number
  locked?: number
  action_requested?: string

  lyrics_body?: string

  lyrics_language?: string
  lyrics_language_description?: string
  script_tracking_url?: string
  html_tracking_url?: string
  copyright?: string
  updated_time?: string
}

export interface MxmLyricsBody {
  lyrics?: MxmLyrics
}

export interface MxmLyricsMessage {
  header?: MxmMessageHeader
  body?: MxmLyricsBody
}

export interface MxmLyricsResponse {
  message?: MxmLyricsMessage
}

export interface MxmSubtitleTime {
  total?: number

  minutes?: number
  seconds?: number
  hundredths?: number

  duration?: number
}

export interface MxmParsedSubtitleItem {
  text?: string

  time?: MxmSubtitleTime
}

export interface MxmSubtitleItem {
  subtitle?: MxmSubtitle
}

export interface MxmSubtitle {
  subtitle_id?: number

  subtitle_body?: string

  subtitle_language?: string
  subtitle_language_description?: string
  restricted?: number
  lyrics_id?: number
  script_tracking_url?: string
  html_tracking_url?: string
  updated_time?: string
}

export interface MxmSubtitleBody {
  subtitle?: MxmSubtitle
}

export interface MxmSubtitleMessage {
  header?: MxmMessageHeader
  body?: MxmSubtitleBody
}

export interface MxmSubtitleResponse {
  message?: MxmSubtitleMessage
}

export interface MxmMacroCalls {
  'track.lyrics.get'?: {
    message?: {
      header?: MxmMessageHeader
      body?: {
        lyrics?: MxmLyrics
      }
    }
  }

  'matcher.track.get'?: {
    message?: {
      header?: MxmMessageHeader
      body?: {
        track?: MxmTrack
      }
    }
  }

  'track.subtitles.get'?: {
    message?: {
      header?: MxmMessageHeader
      body?: {
        subtitle_list?: MxmSubtitleItem[]
      }
    }
  }
}

export interface MxmMacroBody {
  macro_calls?: MxmMacroCalls
}

export interface MxmMacroMessage {
  header?: MxmMessageHeader
  body?: MxmMacroBody
}

export interface MxmMacroResponse {
  message?: MxmMacroMessage
}

export type MxmResponseBody =
  | MxmMacroBody
  | MxmSearchBody
  | MxmLyricsBody
  | MxmSubtitleBody

export interface TokenData {
  value: string

  expires: number
}

export interface CacheEntry<T> {
  value: T

  expires: number
}

export interface TrackInfo {
  title: string

  author: string
  length?: number
  isrc?: string | null
  identifier?: string
  albumName?: string
  sourceName?: string
  uri?: string
}

export interface LyricsLine {
  text: string

  time: number

  duration: number
  words?: Array<{
    text?: string
    time?: number | string
    timestamp?: number | string
    duration?: number
  }>

  kind?: 'lyric' | 'instrumental'

  section?: string

  isBackground?: boolean

  agent?: string

  alternatives?: Array<{
    kind: 'translation' | 'romanization'
    text: string
    language?: string
  }>
}

export interface FormattedLyrics {
  synced: boolean

  lines: LyricsLine[]

  name: string
}

export interface LyricsResultData {
  name?: string

  synced?: boolean

  lines?: LyricsLine[]

  lyricsfile?: string

  provider?: string

  attribution?: {
    name: string
    url: string
    submitter?: { name: string; url: string }
  }

  message?: string

  severity?: string
}

export interface LyricsResult {
  loadType: string

  data: LyricsResultData
}

export interface FetchedLyrics {
  subtitles: LyricsLine[] | null

  lyrics: string | null

  track: MxmTrack
}

export interface ScoredTrack {
  track: MxmTrack

  score: number
}
