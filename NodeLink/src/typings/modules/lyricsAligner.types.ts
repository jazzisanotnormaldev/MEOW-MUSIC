export interface AlignableWord {
  [key: string]: unknown

  text?: string

  timestamp?: number | string

  time?: number | string

  duration?: number
}

export interface AlignableLyricsLine extends LyricsLine {
  text: string

  time: number

  words?: AlignableWord[]
}

export interface YouTubeLyricsAlignmentData {
  lines?: AlignableLyricsLine[] | null
}

export interface FlattenedYouTubeWord {
  text: string

  time: number
}

export interface SequenceMatch {
  index: number

  time: number

  score: number
}

export interface PendingDeviation {
  offset: number

  index: number
}

import type { LyricsLine } from '../lyrics/musixmatch.types.ts'
