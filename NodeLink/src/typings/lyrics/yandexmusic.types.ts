import type { TrackInfo } from '../sources/source.types.ts'
import type { HttpRequestResult } from '../utils.types.ts'

export interface YandexLyricsSignPayload {
  sign: string

  timestamp: number
}

export interface YandexLyricsApiResponse {
  error?: unknown

  result?: {
    downloadUrl?: string
  }
}

export interface YandexLyricsRoutePlanner {
  getIP?: () => string | null | undefined
}

export interface YandexLyricsCredentialManager {
  get: <T = unknown>(key: string) => T | null
}

export interface YandexLyricsOptions {
  lyrics?: {
    yandexmusic?: {
      accessToken?: string
    }
  }

  sources?: {
    yandexmusic?: {
      accessToken?: string
    }
  }
}

export interface NodelinkInstanceForYandexLyrics {
  options: YandexLyricsOptions

  credentialManager: YandexLyricsCredentialManager

  routePlanner?: YandexLyricsRoutePlanner
}

export type YandexLyricsTrackInfo = Pick<TrackInfo, 'identifier' | 'title'>

export type YandexHttpResult = HttpRequestResult & {
  body?: string | YandexLyricsApiResponse
}
