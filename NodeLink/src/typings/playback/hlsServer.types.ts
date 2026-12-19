import type { Buffer } from 'node:buffer'
import type { Readable, Transform } from 'node:stream'
import type { EncodedTrackPayload } from '../utils.types.ts'
import type { FiltersState } from './player.types.ts'

export interface HlsOpusConfig {
  sampleRate: number
  channels: number
  frameSize: number
  preSkip: number
}

export interface HlsMediaSegmentData {
  sequence: number
  duration: number
  startTimeMs: number
  endTimeMs: number
  data: Buffer
}

export interface HlsSegmentCacheEntry {
  data: Buffer
  contentType: string
  createdAt: number
}

export interface HlsPlaylistEntry {
  sequence: number
  duration: number
  uri: string
}

export interface HlsPlaylistBuildOptions {
  encodedTrack: string
  trackLengthMs: number
  segmentDurationSec: number
  isStream: boolean
  baseUrl?: string
  sessionId?: string
  version?: number
  liveSegments?: Array<{ sequence: number; duration: number }>
}

export interface HlsSessionOptions {
  sessionId: string
  encodedTrack: string
  track: EncodedTrackPayload
  segmentDurationSec: number
  volume: number
  filters: FiltersState
}

export interface HlsFeeder {
  startSegment: number
  nextSegment: number
  baseMediaDecodeTime: bigint
  targetFrames: number
  currentPackets: Buffer[]
  pcmStream:
    | (Readable & {
        destroy: (error?: Error) => void
        isPaused?: () => boolean
      })
    | null
  fetchedStream: (Readable & { destroy: (error?: Error) => void }) | null
  encoder: Transform & { destroy: () => void }
  ended: boolean
  destroy: () => void
}

export interface HlsSessionInternal {
  id: string
  encodedTrack: string
  track: EncodedTrackPayload
  segmentDurationSec: number
  volume: number
  filters: FiltersState
  initSegment: Buffer
  segments: Map<number, Buffer>
  pendingSegments: Map<number, Promise<Buffer>>
  pendingResolvers: Map<number, (data: Buffer) => void>
  pendingRejecters: Map<number, (err: Error) => void>
  createdAt: number
  lastAccessedAt: number
  lastRequestedSegment: number
  feeder: HlsFeeder | null
  feederStarting: Promise<void> | null
  livePackets: Buffer[]
  liveCurrentSeq: number
  destroyed: boolean
  destroy: () => void
}
