import type { Readable, Transform, TransformOptions } from 'node:stream'
import type {
  AudioMixer,
  AudioResource,
  FiltersState,
  NodeLink,
  StreamInfo
} from './player.types.ts'

export interface AudioConfig {
  sampleRate: number
  channels: number
  frameSize: number
  highWaterMark: number
}

export interface BufferThresholds {
  maxCompressed: number
  minCompressed: number
}

export interface AudioConstants {
  pcmFloatFactor: number
  maxDecodesPerTick: number
  decodeIntervalMs: number
}

export interface MpegtsConfig {
  syncByte: number
  packetSize: number
  aacStreamType: number
  mp3StreamType: number
  mp3StreamType2: number
}

export interface DownmixCoefficients {
  center: number
  surround: number
  lfe: number
}

export interface Mp4Atom {
  type: string
  size: number
  data: Buffer
  offset: number
}

export interface ADTSFrameInfo {
  start: number
  end: number
  frame: Buffer
}

export interface FlvDemuxerLike extends Transform {
  on(event: 'data', listener: (audioTag: Buffer) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  write(
    chunk: Buffer,
    encoding?: BufferEncoding,
    callback?: (error?: Error | null) => void
  ): boolean
  write(chunk: Buffer, callback?: (error?: Error | null) => void): boolean
  end(callback?: (error?: Error | null) => void): this
  end(chunk: Buffer, callback?: (error?: Error | null) => void): this
  end(
    chunk: Buffer,
    encoding?: BufferEncoding,
    callback?: (error?: Error | null) => void
  ): this
  destroy(error?: Error): this
}

export interface AACConfig {
  profile: number
  samplingIndex: number
  channelCount: number
  sampleRate?: number
  trackId?: number
  defaultSampleSize?: number
}

export interface DecodeResult {
  samples: Buffer
  sampleRate: number
  channels: number
}

export interface AACDecodeResult {
  pcm: Float32Array
  sampleRate: number
  channels: number
  samplesPerChannel: number
}

export interface PendingChunk {
  chunk: Buffer
  callback: (error?: Error | null) => void
}

export interface FMP4StreamState {
  mode: 'READ_HEADER' | 'READ_BODY' | 'STREAM_MDAT'
  offset: number
  boxSize: number
  boxType: string
  headerSize: number
  moofBuffer: Buffer
  samples: number[]
}

export interface SeekableStreamMeta {
  contentType: string
  codec?: {
    container?: string
  }
}

export interface ErrorResponse {
  exception: {
    message: string
    severity: string
    cause: string
  }
}

export interface SymphoniaDecoderLike {
  bufferedBytes: number
  isProbed: boolean
  push(chunk: Buffer): void
  initialize(codecRegistryHint?: string | null): boolean
  decode(): DecodeResult | null
  closeInput(): void
  flush(): void
  free(): void
}

export interface FAAD2DecoderLike {
  ready: Promise<void>
  configure(frame: Buffer, autoDetect?: boolean): Promise<void>
  decode(frame: Buffer): AACDecodeResult | null
  free?(): void
  destroy?(): void
}

export interface RingBufferLike {
  length: number
  write(chunk: Buffer): void
  read(count: number): Buffer | null
  skip(count: number): number
  peek(count: number): Buffer | null
  clear(): void
  dispose(): void
}

export interface OpusDecoderOptions {
  rate: number
  channels: number
  frameSize: number
}

export interface OpusEncoderLike extends Transform {
  setDTX(enabled: boolean): void
}

export interface VolumeTransformerOptions {
  type: string
  volume: number
  enableAGC?: boolean
  lookaheadMs?: number
  gateThresholdLUFS?: number
}

export interface FadeTransformerOptions {
  type: string
  volume: number
  sampleRate: number
  channels: number
}

export interface SymphoniaDecoderStreamOptions extends TransformOptions {
  resamplingQuality?: string
  codecRegistryHint?: string | null
  highWaterMark?: number
}

export interface AACDecoderStreamOptions extends TransformOptions {
  resamplingQuality?: ResamplingQuality
}

export interface FMP4StreamOptions extends TransformOptions {
  bufferMode?: boolean
}

export type CreateAudioResourceFn = (
  stream: Readable,
  type: string,
  nodelink: NodeLink,
  initialFilters?: FiltersState,
  volume?: number,
  audioMixer?: AudioMixer | null,
  returnPCM?: boolean,
  enableAGC?: boolean,
  enableCrossfade?: boolean,
  processingMode?:
    | import('../../playback/processing/audioContract.ts').AudioProcessingMode
    | null
) => Promise<AudioResource>

export type CreateSeekableAudioResourceFn = (
  url: string,
  seekTime: number,
  endTime: number | undefined,
  nodelink: NodeLink,
  initialFilters: FiltersState,
  player: { streamInfo: StreamInfo; loudnessNormalizer?: boolean },
  volume?: number,
  audioMixer?: AudioMixer | null,
  processingMode?:
    | import('../../playback/processing/audioContract.ts').AudioProcessingMode
    | null
) => Promise<AudioResource | ErrorResponse>

export type CreatePCMStreamFn = (
  stream: Readable,
  type: string,
  nodelink: NodeLink,
  volume?: number,
  filters?: FiltersState
) => Transform

export type ResamplingQuality =
  | 'best'
  | 'medium'
  | 'fastest'
  | 'zero order holder'
  | 'linear'

export interface FLVAudioTag {
  body: Buffer
  aacPacketType: number
}

export interface StreamAudioResourceOptions {
  stream: Readable
  type: string
  nodelink: NodeLink
  initialFilters: FiltersState
  volume: number
  audioMixer: AudioMixer | null
  returnPCM: boolean
  enableAGC?: boolean
}
