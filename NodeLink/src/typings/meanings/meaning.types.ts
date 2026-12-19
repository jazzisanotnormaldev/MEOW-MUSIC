import type { NodelinkConfig } from '../config/config.types.ts'

export interface MeaningTrackInfo {
  sourceName?: string
  title?: string
  author?: string
  length?: number
  uri?: string | null
}

export interface DecodedMeaningTrack {
  info?: MeaningTrackInfo
}

export interface MeaningTranslation {
  language: {
    source: string
    target: string
  }
  title: string | null
  description: string | null
  paragraphs: string[]
}

export interface MeaningMetaData {
  id: string | number | null
  localeId: string | number | null
  origin: string | number | null
  submittedBy: string | null
  reviewedBy: string | null
}

export interface MeaningSongData {
  title: string | null
  artist: string | null
  youtubeId: string | null
  letrasId: string | number | null
  artworkUrl: string | null
}

export interface MeaningData {
  title: string | null
  description: string | null
  paragraphs: string[]
  translation: MeaningTranslation | null
  url: string
  type: 'track' | 'artist'
  meaningMeta: MeaningMetaData
  song: MeaningSongData
  provider?: string
  [key: string]: unknown
}

export interface MeaningErrorData {
  message: string
  severity: string
  [key: string]: unknown
}

export type MeaningLoadResult =
  | { loadType: 'meaning'; data: MeaningData }
  | { loadType: 'empty'; data: Record<string, never> }
  | { loadType: 'error'; data: MeaningErrorData }

export interface MeaningSourceInstance {
  priority?: number
  setup: () => Promise<boolean>
  getMeaning: (
    trackInfo: MeaningTrackInfo,
    language?: string
  ) => Promise<MeaningLoadResult>
}

export interface MeaningManagerContext {
  options: NodelinkConfig
}

export type MeaningSourceConstructor = new (
  nodelink: MeaningManagerContext
) => MeaningSourceInstance
