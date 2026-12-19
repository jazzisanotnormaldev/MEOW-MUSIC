import type { Readable } from 'node:stream'
import type { AudioProcessingMode } from '../../playback/processing/audioContract.ts'
import type { HeadQueue } from '../../workers/headQueue.ts'
import type { NodelinkConfig as NodeLinkConfig } from '../config/config.types.ts'
import type {
  LoggerFn,
  LyricsManagerLike,
  NodeLink,
  PlayerVoiceState,
  PlayPayload,
  StatsManagerLike
} from '../playback/player.types.ts'
import type {
  CredentialManager as CredentialManagerLike,
  MeaningManager as MeaningManagerLike,
  RoutePlannerManager as RoutePlannerManagerLike,
  SourceInstance as SourceInstanceBase,
  SourceManager as SourceManagerBase,
  TrackCacheManager as TrackCacheManagerLike,
  TrackInfo,
  TrackStreamResult,
  SourceStreamCapabilities,
  TrackUrlResult
} from '../sources/source.types.ts'

export type WorkerCommandPayload = Record<string, unknown> | undefined

export interface WorkerCommand {
  type: string
  requestId: string
  payload: WorkerCommandPayload
}

export interface GuildQueueEntry {
  queue: HeadQueue<WorkerCommand>
  processing: boolean
}

export type WorkerInterceptor = (
  type: string,
  payload: WorkerCommandPayload
) => boolean | Promise<boolean>

export type AudioInterceptor = (stream: Readable) => unknown

export interface WorkerExtensions extends Record<string, unknown> {
  workerInterceptors: WorkerInterceptor[]
  audioInterceptors: AudioInterceptor[]
  filters?: Map<string, unknown>
}

export interface WorkerNodeLink
  extends Omit<NodeLink, 'extensions' | 'trackCacheManager'> {
  options: NodeLinkConfig & NodeLink['options']
  logger: LoggerFn
  voiceRelay?: NodeLink['voiceRelay']
  statsManager: WorkerStatsManager
  credentialManager: CredentialManagerLike
  trackCacheManager: TrackCacheManagerLike
  sources: SourceManagerBase
  lyrics: WorkerLyricsManager | null
  meanings: MeaningManagerLike | null
  routePlanner: RoutePlannerManagerLike
  connectionManager: ConnectionManagerLike
  pluginManager: import('../../managers/pluginManager.ts').default
  extensions: WorkerExtensions
  registerWorkerInterceptor: (fn: WorkerInterceptor) => void
  registerSource: (name: string, source: SourceInstanceBase) => void
  registerFilter: (name: string, filter: unknown) => void
  registerAudioInterceptor: (fn: AudioInterceptor) => void
  getLyricsManager: () => Promise<WorkerLyricsManager>
  getMeaningManager: () => Promise<MeaningManagerLike>
  [key: string]: unknown
}

export type PCMStream = TrackStreamResult['stream'] & {
  destroyed?: boolean
}

export interface ActiveStreamEntry {
  pcmStream: PCMStream
  fetched: TrackStreamResult & { type?: string }
  cancelled: boolean
  cleaned: boolean
}

export type WorkerPlayer = {
  track: unknown
  isPaused: boolean
  connection?: {
    statistics?: {
      packetsSent?: number
      packetsLost?: number
      packetsExpected?: number
    }
  }
  guildId: string
  session?: {
    id?: string
    userId?: string
    isPaused?: boolean
    eventQueue?: string[]
  }
  emitEvent: (type: string, payload?: Record<string, unknown>) => void
  _sendUpdate: () => boolean
  _lastStreamDataTime?: number
  _isRestoring?: boolean
  updateVoice: (voice: PlayerVoiceState) => void
  volume: (volume: number) => void
  setFilters: (filters: Record<string, unknown> | object) => void
  pause: (pause: boolean) => void
  play: (track: PlayPayload) => Promise<unknown>
  destroy: (disconnect?: boolean) => void
  exportHandoffState: () => PlayerHandoffSnapshot
} & Record<string, unknown>

export type WorkerStatsManager = StatsManagerLike & {
  initialize: () => Promise<void>
}

export type WorkerLyricsManager = LyricsManagerLike & {
  loadFolder: () => Promise<void>
  startSourceLifecycle?: () => void
  closeSourceLifecycle?: () => Promise<void>
}

export interface ConnectionManagerLike {
  start: () => void
  stop: () => void
}

export interface CreatePlayerPayload {
  sessionId: string
  guildId: string
  userId: string
  voice?: PlayerVoiceState
  audioProcessingMode?: AudioProcessingMode | null
}

export interface PlayerHandoffSnapshot {
  guildId: string
  sessionId: string
  userId: string
  track?: PlayPayload & { track?: string }
  position?: number
  capturedAt?: number
  isPaused?: boolean
  volume?: number
  filters?: Record<string, unknown> | object
  voice?: PlayerVoiceState
  contentLength?: number | null
  downloadedBytes?: number
}

export interface RestorePlayerPayload {
  snapshot: PlayerHandoffSnapshot
}

export interface LoadStreamPayload {
  representation?: { header?: string; skip: number; length?: number }
  resolvedTrackUrl?: TrackUrlResult & { streamCapabilities?: SourceStreamCapabilities }
  decodedTrackInfo?: TrackInfo
  guildId?: string
  streamId?: string
  position?: number
  volume?: number
  filters?: Record<string, unknown>
  itag?: number
  passthrough?: boolean
}
