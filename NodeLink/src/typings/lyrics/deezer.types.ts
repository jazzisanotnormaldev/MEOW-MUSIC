import type { SourceResult, TrackInfo } from '../sources/source.types.ts'
import type { BestMatchCandidate, BestMatchTrackInfo } from '../utils.types.ts'

export interface DeezerJwtResponse {
  jwt?: string
}

export interface DeezerLyricsWord {
  start: number

  end: number

  word: string
}

export interface DeezerSynchronizedWordByWordLine {
  start: number

  end: number

  words: DeezerLyricsWord[]
}

export interface DeezerSynchronizedLine {
  milliseconds: number

  duration: number

  line: string
}

export interface DeezerLyricsPayload {
  text?: string

  synchronizedWordByWordLines?: DeezerSynchronizedWordByWordLine[]

  synchronizedLines?: DeezerSynchronizedLine[]
}

export interface DeezerGraphqlResponse {
  data?: {
    track?: {
      lyrics?: DeezerLyricsPayload
    }
  }
}

export interface DeezerSearchCandidate extends BestMatchCandidate {
  info: BestMatchTrackInfo & Pick<TrackInfo, 'identifier'>
}

export interface DeezerLyricsSourceManager {
  search: (source: string, query: string) => Promise<SourceResult>
}

export interface NodelinkInstanceForDeezerLyrics {
  sources: DeezerLyricsSourceManager
}
