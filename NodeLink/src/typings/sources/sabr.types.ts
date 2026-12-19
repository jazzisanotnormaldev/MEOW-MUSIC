
import type {
  ClientInfoMsg,
  FormatIdMsg,
  FormatInitializationMetadataMsg,
  MediaHeaderMsg,
  NextRequestPolicyMsg,
  UMPPartId
} from '../../sources/youtube/sabr/protor.ts'

export type {
  ClientAbrStateMsg,
  ClientInfoMsg,
  FormatIdMsg,
  FormatInitializationMetadataMsg,
  MediaHeaderMsg,
  NextRequestPolicyMsg,
  SabrContextSendingPolicyMsg,
  SabrContextUpdateMsg,
  SabrErrorMsg,
  SabrRedirectMsg,
  StreamProtectionStatusMsg,
  TimeRangeMsg,
  VideoPlaybackAbrRequestMsg
} from '../../sources/youtube/sabr/protor.ts'

export {
  base64ToU8,
  concatenateChunks,
  FormatId,
  FormatInitializationMetadata,
  MediaHeader,
  NextRequestPolicy,
  PlaybackStartPolicy,
  ProtoReader,
  ProtoWriter,
  ReloadPlaybackContext,
  RequestCancellationPolicy,
  RequestIdentifier,
  SabrContextSendingPolicy,
  SabrContextUpdate,
  SabrError,
  SabrRedirect,
  StreamProtectionStatus,
  UMPPartId,
  UMPWriter,
  VideoPlaybackAbrRequest
} from '../../sources/youtube/sabr/protor.ts'

export interface SabrStreamConfig {
  videoId: string

  serverAbrStreamingUrl?: string

  videoPlaybackUstreamerConfig?: string | Uint8Array

  clientInfo?: ClientInfoMsg

  formats?: FormatEntry[]

  poToken?: string | Uint8Array | null

  visitorData?: string

  accessToken?: string

  userAgent?: string

  startTime?: number

  positionCallback?: (positionMs: number) => void

  playbackPaused?: () => boolean

  previousSession?: PreviousSessionState

  playbackCookie?: string | Uint8Array
}

export interface FormatEntry {
  itag: number

  mimeType?: string

  bitrate?: number

  audioTrackId?: string

  xtags?: string

  lastModified?: string

  [key: string]: unknown
}

export interface PreviousSessionState {
  requestNumber: number

  bandwidthEstimate: number

  nextRequestPolicy?: NextRequestPolicyMsg

  sabrContexts?: Array<{
    type: number
    value: Uint8Array
    sendByDefault?: boolean
  }>

  activeSabrContextTypes?: number[]
}

export type UmpPartType = (typeof UMPPartId)[keyof typeof UMPPartId]

export interface UmpPart {
  type: UmpPartType

  size: number

  data: CompositeBuffer
}

export interface IncompleteUmpPart {
  type: number

  size: number

  headerSize: number

  data: CompositeBuffer

  incomplete: true
}

export type UmpPartHandler = (part: UmpPart) => void

export interface DownloadedSegment {
  segmentNumber: number

  durationMs: number

  byteLength: number

  startMs: number

  endMs: number
}

export interface PartialSegmentQueueEntry {
  formatIdKey: string

  segmentNumber: number

  mediaHeader: MediaHeaderMsg

  durationMs: string

  loadedBytes: number

  discard?: boolean
}

export interface FormatInitializationEntry {
  formatInitializationMetadata: FormatInitializationMetadataMsg
}

export interface ActivePartial {
  type: number

  totalSize: number

  headerSize: number

  processedBytes: number

  id: number | undefined
}

export interface AbrState {
  playerTimeMs: number

  bandwidthEstimate: number

  enabledTrackTypesBitfield: number

  audioTrackId: string

  playerState: bigint

  visibility: number

  playbackRate: number

  lastManualSelectedResolution: number

  stickyResolution: number

  clientViewportIsFlexible: boolean
}

export interface SawFlags {
  media: boolean

  mediaHeader: boolean

  mediaEnd: boolean

  nextRequestPolicy: boolean

  playbackStartPolicy: boolean

  requestIdentifier: boolean

  requestCancellationPolicy: boolean

  sabrError: boolean

  sabrRedirect: boolean

  sabrContextUpdate: boolean

  streamProtectionStatus: boolean
}

export interface PartSequenceEntry {
  type: number

  name: string

  size: number
}

export interface PartDumpEntry {
  type: number

  name: string

  size: number

  sha256: string

  payloadB64: string

  payloadB64Truncated: boolean

  decoded?: Record<string, unknown>
}

export interface TrafficLogEntry {
  ts: string

  dir: 'client->yt' | 'yt->client'

  rn: number

  url?: string

  status?: number

  ok?: boolean

  statusText?: string

  requestBodyBytes?: number

  requestBodySha256?: string

  requestBodyB64?: string

  requestBodyB64Truncated?: boolean

  playerTimeMs?: number | string

  selectedAudioItags?: number[]

  initializationItags?: number[]

  bufferedRanges?: Array<{
    itag?: number
    startMs: string
    durMs: string
    seg: [number, number]
  }>

  cookieLen?: number

  contexts?: Array<{ type: number; valueLen: number }>

  unsentContexts?: number[]

  responseBytes?: number

  responseSha256?: string

  responseBodyB64?: string

  responseBodyB64Truncated?: boolean

  contentType?: string

  contentLength?: string

  durationMs?: number

  parts?: Record<string, number>

  partSeq?: PartSequenceEntry[]

  partDumps?: PartDumpEntry[]

  saw?: SawFlags

  errorText?: string

  policy?: {
    backoffTimeMs: number
    cookieLen: number
    targetAudioReadaheadMs?: number
    minAudioReadaheadMs?: number
    maxTimeSinceLastRequestMs?: number
  }

  [key: string]: unknown
}

export interface BufferedRangeSummary {
  formatId?: FormatIdMsg

  startTimeMs?: string

  durationMs?: string

  startSegmentIndex?: number

  endSegmentIndex?: number

  timeRange?: {
    startTicks?: string
    durationTicks?: string
    timescale?: number
  }
}

export interface DetailedStateParams {
  abrState?: AbrState

  audioFormat?: FormatEntry

  videoFormat?: FormatEntry

  initializationFormatIds?: FormatIdMsg[]

  selectedAudioFormatIds?: FormatIdMsg[]

  selectedVideoFormatIds?: FormatIdMsg[]

  bufferedRanges?: BufferedRangeSummary[]

  contexts?: Array<{ type: number; value: Uint8Array }>

  unsent?: number[]
}

export declare class CompositeBuffer {
  chunks: Uint8Array[]

  currentChunkOffset: number

  currentChunkIndex: number

  totalLength: number

  constructor(chunks?: Uint8Array[])

  append(chunk: Uint8Array | CompositeBuffer): void

  canMergeWithLastChunk(chunk: Uint8Array): boolean

  split(position: number): {
    extractedBuffer: CompositeBuffer
    remainingBuffer: CompositeBuffer
  }

  canReadBytes(position: number, length: number): boolean

  getUint8(position: number): number

  getLength(): number

  focus(position: number): void

  resetFocus(): void
}
