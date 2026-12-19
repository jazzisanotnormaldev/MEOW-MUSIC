import type { Readable } from 'node:stream'
import type { TrackInfo } from './source.types.ts'

export type SourceTestMatcher =
  | { op: 'equals'; value: unknown }
  | { op: 'not-equals'; value: unknown }
  | { op: 'matches'; value: string | RegExp }
  | { op: 'not-matches'; value: string | RegExp }
  | { op: 'between'; min: number; max: number }
  | { op: 'at-least'; value: number }
  | { op: 'at-most'; value: number }
  | { op: 'exists'; value: boolean }

export interface SourceTestVariant {
  id: string
  label?: string
  options?: Record<string, unknown>
  skip?: {
    reason: string
  }
}

export interface SourceTestVariantResult {
  variant: string
  resolved: boolean
  skipped?: boolean
  skipReason?: string
  track?: TrackInfo
  stream?: Readable | NodeJS.ReadableStream | ReadableStream<Uint8Array>
  httpStatus?: number
  headers?: Record<string, string>
  container?: string
  codec?: string
  contentLength?: number
  contentRange?: string
  error?: Error | string
}

export interface SourceVariantHandler {
  executeVariant(
    variant: SourceTestVariant,
    track: TrackInfo,
    streamSpec?: SourceTestStreamSpec
  ): Promise<SourceTestVariantResult>
}

export interface AllowedAudioFormat {
  container: string
  codec: string
}

export interface SourceTestStreamSpec {
  required: boolean
  download:
    | 'complete'
    | {
        mode: 'window'
        maxDurationMs: number
        maxBytes?: number
      }
  minBytes?: number
  validFormats?: readonly AllowedAudioFormat[]
  decodeToEnd?: boolean
}

export interface SourceTestCollectionSpec {
  minItems?: number
  maxItems?: number
  expectedItems?: Partial<Record<keyof TrackInfo, SourceTestMatcher>>[]
  selectTrackForStream?: 'first' | 'last' | number
  expectedSelectedTrack?: number | SourceTestMatcher
}

export interface SourceTestCase {
  id: string
  name: string

  input:
    | {
        type: 'resolve'
        value: string
      }
    | {
        type: 'search'
        value: string
        searchType?: string
      }

  matrix?: {
    variants: readonly SourceTestVariant[]
  }

  expect: {
    result: {
      type: 'track' | 'playlist' | 'search' | 'empty' | 'error'
    }

    metadata?: Partial<Record<keyof TrackInfo, SourceTestMatcher>>

    collection?: SourceTestCollectionSpec

    stream?: SourceTestStreamSpec
  }

  forbid?: {
    resultTypes?: readonly string[]
    metadata?: Partial<Record<keyof TrackInfo, SourceTestMatcher>>
  }

  skip?: {
    reason: string
  }
}
