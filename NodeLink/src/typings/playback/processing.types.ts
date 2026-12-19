import type { Transform, TransformOptions } from 'node:stream'
import type { VoiceAudioStream } from '@performanc/voice'
import type { PlayerTrack } from './player.types.ts'
import type { RingBufferLike } from './streamProcessor.types.ts'

export type {
  AudioAmplitudeBehavior,
  AudioAmplitudeBounds,
  AudioAmplitudeProcessing,
  AudioBlock,
  AudioBlockGainReductionMetrics,
  AudioBlockMetadata,
  AudioCapabilities,
  AudioChannelLayout,
  AudioFormat,
  AudioFormatOptions,
  AudioProcessingMode,
  AudioProcessingTelemetrySnapshot,
  AudioSampleFormat,
  AudioTelemetryBlockInput,
  AudioTelemetryWindowSnapshot
} from '../../playback/processing/audioContract.ts'

export type FadeCurve =
  | 'linear'
  | 'exponential'
  | 'logarithmic'
  | 's-curve'
  | 'sine'
  | 'sinusoidal'

export interface VolumeTransformerOptions extends TransformOptions {
  volume?: number
  fadeDurationMs?: number
  fadeCurve?: FadeCurve
  sampleRate?: number
  channels?: number
  limiterThreshold?: number
  limiterSoftness?: number
  enableAGC?: boolean
  lookaheadMs?: number
  reuseInputBuffer?: boolean
  gateThresholdLUFS?: number
  type?: string
}

export interface IVolumeTransformer extends Transform {
  readonly sampleRate: number
  readonly channels: number
  setVolume(volume: number): void
  process(chunk: Buffer): Buffer
  setAGCEnabled?(enabled: boolean): void
}

export interface IFadeTransformer extends Transform {
  setGain(volume: number): void
  fadeTo(volume: number, durationMs: number, curve?: string): void
  process(chunk: Buffer): Buffer
}

export type ScratchStyle =
  | 'wash'
  | 'backspin'
  | 'baby'
  | 'start'
  | 'stop'
  | 'random'

export interface IScratchTransformer extends Transform {
  scratchTo(durationMs: number, style: ScratchStyle): void
  process(chunk: Buffer): Buffer
  isActive(): boolean
  checkEffectCompleted(): boolean
  getRate(): number
}

export interface ITapeTransformer extends Transform {
  tapeTo(durationMs: number, type: 'start' | 'stop', curve?: string): void
  process(chunk: Buffer): Buffer
  isActive(): boolean
  checkRampCompleted(): boolean
  getRate(): number
}

export interface IFiltersManager extends Transform {
  update(filters: unknown): void
  process(chunk: Buffer): Buffer
  flush(): Buffer
  getRate(): number
}

export interface FadeTransformerOptions extends TransformOptions {
  sampleRate?: number
  channels?: number
  volume?: number
  type?: string
}

export interface TapeTransformerOptions extends TransformOptions {
  sampleRate?: number
  channels?: number
  type?: string
}
export interface LoudnessNormalizerOptions {
  sampleRate?: number
  channels?: number
  targetLoudness?: number
  attackTime?: number
  releaseTime?: number
  shortTermTime?: number
  gateThresholdLUFS?: number
}

export interface AudioMixerConfig {
  maxLayersMix?: number
  defaultVolume?: number
  autoCleanup?: boolean
  enabled?: boolean
}

export interface MixLayer {
  id: string
  stream: VoiceAudioStream
  track: PlayerTrack
  volume: number
  position: number
  startTime: number
  active: boolean
  finishedFeeding: boolean
  ringBuffer: RingBufferLike
  receivedBytes: number
  pending: Buffer
  paused: boolean
  protectedStartFrame?: number | null
  protectedSourceFrameOffset?: number
}
