import type { BestMatchCandidate, BestMatchTrackInfo } from '../utils.types.ts'

export interface LetrasTrackInfo extends BestMatchTrackInfo {
  sourceName: 'letrasmus'
  uri: string
}

export interface LetrasCandidate extends BestMatchCandidate {
  info: LetrasTrackInfo
}

export interface SolrDoc {
  t?: string
  dns?: string
  url?: string
  txt?: string
  art?: string
}

export interface SolrResponse {
  response?: {
    docs?: SolrDoc[]
  }
}

export interface OmqLyricPayload {
  Name?: string
  Artist?: string
  YoutubeID?: string
  ID?: string | number
}

export interface OmqMeaningPayload {
  ID?: string | number
  LocaleID?: string | number
  Origin?: string | number
}

export interface MeaningBlock {
  title: string | null
  body: string[]
}
