import type { TrackInfo } from '../sources/source.types.ts'
import type { LyricsLine } from './musixmatch.types.ts'

export interface BilibiliWbiImagePayload {
  img_url: string

  sub_url: string
}

export interface BilibiliNavResponse {
  data?: {
    wbi_img?: BilibiliWbiImagePayload
  }
}

export interface BilibiliVideoInfoResponse {
  code?: number

  data?: {
    aid?: string | number

    cid?: string | number
  }
}

export interface BilibiliSubtitleItem {
  subtitle_url?: string
}

export interface BilibiliWbiSubtitleResponse {
  code?: number

  data?: {
    subtitle?: {
      subtitles?: BilibiliSubtitleItem[]
    }
  }
}

export interface BilibiliRawSubtitleLine {
  from: number

  to: number

  content: string
}

export interface BilibiliSubtitleFileResponse {
  body?: BilibiliRawSubtitleLine[]
}

export interface BilibiliLyricsPluginInfo {
  aid?: string | number

  cid?: string | number
}

export interface BilibiliLyricsTrackPayload {
  info?: Pick<TrackInfo, 'identifier' | 'sourceName'>

  pluginInfo?: BilibiliLyricsPluginInfo
}

export interface BilibiliLyricsCredentialManager {
  get: <T = unknown>(key: string) => T | null

  set: <T = unknown>(key: string, value: T, ttlMs?: number) => void
}

export interface NodelinkInstanceForBilibiliLyrics {
  credentialManager: BilibiliLyricsCredentialManager
}

export interface BilibiliLyricsData {
  name: string

  synced: true

  lines: LyricsLine[]

  provider?: string
}

export type BilibiliLyricsResult =
  | { loadType: 'lyrics'; data: BilibiliLyricsData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: { message: string; severity: string } }
