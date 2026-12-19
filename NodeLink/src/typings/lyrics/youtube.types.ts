import type { TrackInfo } from '../sources/source.types.ts'
import type { LyricsLine } from './musixmatch.types.ts'

export interface YouTubeCaptionTrack {
  languageCode: string

  name: string

  isTranslatable?: boolean

  baseUrl: string

  kind?: string
}

export interface YouTubeLyricsLanguageDescriptor {
  code: string

  name: string

  isTranslatable?: boolean
}

export interface YouTubeCaptionWord {
  text: string

  timestamp: number

  duration: number
}

export interface YouTubeLyricsLine extends LyricsLine {
  words?: YouTubeCaptionWord[]
}

export interface YouTubeCaptionSegment {
  utf8: string

  tOffsetMs?: number
}

export interface YouTubeCaptionEvent {
  tStartMs: number

  dDurationMs?: number

  segs?: YouTubeCaptionSegment[]
}

export interface YouTubeCaptionResponse {
  events?: YouTubeCaptionEvent[]
}

export interface YouTubeResolvedTrack {
  loadType?: string

  data?: {
    pluginInfo?: {
      captions?: YouTubeCaptionTrack[] | string
    }
  }
}

export type YouTubeLyricsTrackInfo = Pick<
  TrackInfo,
  'uri' | 'sourceName' | 'title'
>

export interface YouTubeLyricsSourceManager {
  resolve: (uri: string, sourceName?: string) => Promise<YouTubeResolvedTrack>
}

export interface NodelinkInstanceForYouTubeLyrics {
  sources: YouTubeLyricsSourceManager
}

export interface YouTubeLyricsData {
  name: string

  synced: true

  lang: string

  lines: YouTubeLyricsLine[]

  langs: YouTubeLyricsLanguageDescriptor[]

  provider?: string
}

export type YouTubeLyricsResult =
  | { loadType: 'lyrics'; data: YouTubeLyricsData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: { message: string; severity: string } }
