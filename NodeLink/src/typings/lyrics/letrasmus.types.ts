import type { TrackInfo } from '../sources/source.types.ts'
import type { LyricsLine } from './musixmatch.types.ts'

export interface LetrasSolrDoc {
  t?: string

  dns?: string

  url?: string

  txt?: string

  art?: string
}

export interface LetrasSolrResponse {
  response?: {
    docs?: LetrasSolrDoc[]
  }
}

export interface LetrasOmqLyricPayload {
  ID?: string | number

  YoutubeID?: string

  Name?: string

  SongLanguage?: string
}

export interface LetrasTranslationLanguageEntry {
  languageCode?: string

  url?: {
    artist?: string

    song?: string

    translation?: string
  }
}

export interface LetrasSubtitleApiResponse {
  status?: string

  Original?: {
    Subtitle?: string
  }
}

export type LetrasSubtitleRawEntry = [unknown, unknown, unknown, ...unknown[]]

export interface LetrasLyricsLanguagePayload {
  requested: string | null

  resolved: string | null

  type: 'original' | 'translation'
}

export type LetrasLyricsTrackInfo = Pick<
  TrackInfo,
  'title' | 'author' | 'uri' | 'sourceName'
>

export interface LetrasLyricsData {
  name: string

  synced: boolean

  language: LetrasLyricsLanguagePayload

  lines: LyricsLine[]

  provider?: string
}

export type LetrasMusLyricsResult =
  | { loadType: 'lyrics'; data: LetrasLyricsData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: { message: string; severity: string } }
