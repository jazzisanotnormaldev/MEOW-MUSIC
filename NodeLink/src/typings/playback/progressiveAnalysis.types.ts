
import type { Readable } from 'node:stream'
import type { TrackInfo } from '../sources/source.types.ts'
import type { TrackInfoExtended } from './player.types.ts'

export type AnalysisSampleFormat = 's16le' | 'f32le'

export interface AnalysisPcmFormat {
  readonly sampleRate: number
  readonly channels: number
  readonly sampleFormat: AnalysisSampleFormat
  readonly bytesPerSample: number
  readonly bytesPerFrame: number
}

export function createAnalysisPcmFormat(
  options?: Partial<Omit<AnalysisPcmFormat, 'bytesPerSample' | 'bytesPerFrame'>>
): AnalysisPcmFormat {
  const sampleRate = options?.sampleRate ?? 48000
  const channels = options?.channels ?? 2
  const sampleFormat = options?.sampleFormat ?? 's16le'
  const bytesPerSample = sampleFormat === 's16le' ? 2 : 4
  const bytesPerFrame = channels * bytesPerSample

  return {
    sampleRate,
    channels,
    sampleFormat,
    bytesPerSample,
    bytesPerFrame
  }
}

export const STANDARD_ANALYSIS_PCM_FORMAT: AnalysisPcmFormat =
  createAnalysisPcmFormat({
    sampleRate: 48000,
    channels: 2,
    sampleFormat: 's16le'
  })

export function bytesToMediaMs(
  bytes: number,
  format: AnalysisPcmFormat = STANDARD_ANALYSIS_PCM_FORMAT
): number {
  const fullFrames = Math.floor(bytes / format.bytesPerFrame)
  return (fullFrames / format.sampleRate) * 1000
}

export function mediaMsToBytes(
  ms: number,
  format: AnalysisPcmFormat = STANDARD_ANALYSIS_PCM_FORMAT
): number {
  const frames = Math.round((ms * format.sampleRate) / 1000)
  return frames * format.bytesPerFrame
}

export function alignBytesToFrames(
  bytes: number,
  format: AnalysisPcmFormat = STANDARD_ANALYSIS_PCM_FORMAT
): number {
  return bytes - (bytes % format.bytesPerFrame)
}

export function framesToMediaMs(
  frames: number,
  sampleRate = STANDARD_ANALYSIS_PCM_FORMAT.sampleRate
): number {
  return (frames / sampleRate) * 1000
}

export function mediaMsToFrames(
  ms: number,
  sampleRate = STANDARD_ANALYSIS_PCM_FORMAT.sampleRate
): number {
  return Math.round((ms * sampleRate) / 1000)
}

export type AnalysisAccessMode = 'random' | 'segmented' | 'sequential' | 'none'

export interface AnalysisCapabilitiesBase {
  readonly accessMode: AnalysisAccessMode
  readonly accurateTimeSeek: boolean
  readonly resumable: boolean
  readonly earlyAbort: boolean
  readonly maxWindowDurationMs?: number
}

export interface RandomAnalysisCapabilities extends AnalysisCapabilitiesBase {
  readonly accessMode: 'random'
}

export interface SegmentedAnalysisCapabilities
  extends AnalysisCapabilitiesBase {
  readonly accessMode: 'segmented'
}

export interface SequentialAnalysisCapabilities
  extends AnalysisCapabilitiesBase {
  readonly accessMode: 'sequential'
  readonly accurateTimeSeek: false
  readonly resumable: false
}

export interface NoneAnalysisCapabilities extends AnalysisCapabilitiesBase {
  readonly accessMode: 'none'
  readonly accurateTimeSeek: false
  readonly resumable: false
  readonly earlyAbort: false
}

export type AnalysisCapabilities =
  | RandomAnalysisCapabilities
  | SegmentedAnalysisCapabilities
  | SequentialAnalysisCapabilities
  | NoneAnalysisCapabilities

export interface AnalysisWindow {
  readonly startTimeMs: number
  readonly durationMs: number
  readonly signal: AbortSignal
}

export interface AnalysisWindowStream extends Readable {
  startMs?: number
  startFrame?: number
}

export interface WindowedAnalysisStreamProvider {
  readonly capabilities:
    | RandomAnalysisCapabilities
    | SegmentedAnalysisCapabilities

  openAnalysisWindow(
    track: TrackInfo | TrackInfoExtended,
    window: AnalysisWindow,
    additionalData?: Record<string, unknown>
  ): Promise<Readable | AnalysisWindowStream>
}

export interface SequentialAnalysisStreamProvider {
  readonly capabilities: SequentialAnalysisCapabilities
}

export interface NoneAnalysisStreamProvider {
  readonly capabilities: NoneAnalysisCapabilities
}

export type AnalysisStreamProvider =
  | WindowedAnalysisStreamProvider
  | SequentialAnalysisStreamProvider
  | NoneAnalysisStreamProvider

export interface MusicalBandEnergy {
  readonly low: number
  readonly mid: number
  readonly high: number
}

export interface TemporalFeaturePoint {
  readonly timestampMs: number
  readonly rms: number
  readonly peak: number
  readonly bands: MusicalBandEnergy
  readonly onset: boolean
  readonly beat: boolean
  readonly vocalActivity: number
  readonly isSilence: boolean
  readonly confidence: number
}

export interface TemporalFeatureMap {
  readonly trackId: string
  readonly durationMs: number
  readonly analyzedUntilMs: number
  readonly points: readonly TemporalFeaturePoint[]
  readonly naturalOutroPointMs: number | null
  readonly energyDecayStartMs: number | null
  readonly sourceEndRms: number
  readonly confidence: number
}

export interface ProgressivePcmChunk {
  readonly data: Buffer
  readonly startFrame: number
  readonly frameCount: number
}

export interface IncrementalAnalyzer {
  pushPcm(chunk: ProgressivePcmChunk | Buffer, startFrame?: number): void

  getSnapshot(): TemporalFeatureMap

  finalize(): TemporalFeatureMap

  reset(): void
}

export type TapOverflowPolicy = 'drop' | 'abort'

export interface IPlaybackStreamTap {
  write(chunk: Buffer, startFrame?: number): void
  detach(): void
  readonly isAttached: boolean
}

export interface ProgressiveReaderOptions {
  readonly targetFormat?: AnalysisPcmFormat
  readonly inputFormat?: AnalysisPcmFormat
  readonly highWaterMark?: number
  readonly tapQueueLimitBytes?: number
  readonly tapOverflowPolicy?: TapOverflowPolicy
  readonly onTapOverflow?: (droppedBytes: number) => void
}

export interface ProgressiveReadStats {
  readonly totalBytesRead: number
  readonly totalFramesRead: number
  readonly totalMediaMs: number
  readonly droppedBytes: number
  readonly isAborted: boolean
}
