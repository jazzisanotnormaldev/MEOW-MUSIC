
import type { Readable } from 'node:stream'
import type {
  StatsMetricsPayload,
  StatsSnapshot,
  WorkerMetricsPayload
} from '../api/stats.types.ts'
import type { NodelinkConfig } from '../config/config.types.ts'
import type {
  CredentialEntry,
  CredentialManagerStats
} from '../modules/credential.types.ts'
import type { LoggerFn, TrackInfoExtended } from '../playback/player.types.ts'
import type { TrackCacheEntry } from '../playback/trackCache.types.ts'
import type { SourceHealthMetricPayload } from './sourceHealth.types.ts'

export type { SourceHealthMetricPayload } from './sourceHealth.types.ts'

export interface SourceWorkerConfig {
  maxConcurrentTasks?: number
  maxConcurrentStreams?: number
  maxQueuedTasks?: number
  eventLoopResolutionMs?: number
  lifecycle?: SourceLifecycleConfig
  microWorkers?: number
  tasksPerWorker?: number
  scaleUpThreshold?: number
  scaleCooldownMs?: number
  silentLogs?: boolean
}

export interface SourceLifecycleConfig {
  pinned?: string[]
  prewarm?: string[]
  idleMs?: number
  maxPreparing?: number
  maxPending?: number
  maxActivePerProvider?: number
  backoffMs?: number
  minAvailableMemoryMb?: number
}

export interface SourceRuntimeSnapshot {
  activeTasks: number
  queuedTasks: number
  streams: number
  memory: NodeJS.MemoryUsage
  cpuUserMs: number
  cpuSystemMs: number
  eventLoopUtilization: number
  eventLoopDelayP99Ms: number
  taskTimings: Partial<
    Record<
      TaskType,
      {
        count: number
        queueMeanMs: number
        queueP99Ms: number
        executionMeanMs: number
        executionP99Ms: number
      }
    >
  >
  lifecycle: {
    sources: Array<{
      name: string
      state: 'cold' | 'prewarming' | 'warm' | 'draining' | 'backoff'
      active: number
      pinned: boolean
      setupCount: number
      setupFailures: number
      setupDurationMs: number
      prewarmCount: number
      disposalCount: number
      lastDemandPreparationMs: number
    }>
    preparing: number
    pending: number
    skippedProbes: number
  }
}

export interface WorkerData {
  config: Record<string, unknown>
  silentLogs: boolean
  threadId: number
}

export interface WorkerMessage {
  type: string
}

export interface ReadyMessage extends WorkerMessage {
  type: 'ready'
  pid?: number
  healthProbeSources?: string[]
}

export interface ResultMessage extends WorkerMessage {
  type: 'result'
  socketPath: string
  id: string
  result?: string
  error?: string
}

export interface BinaryResultMessage extends WorkerMessage {
  type: 'binaryResult'
  socketPath: string
  id: string
  result?: ArrayBuffer
  error?: string
}

export interface StreamMessage extends WorkerMessage {
  type: 'stream'
  socketPath: string
  id: string
  chunk: Buffer | string
}

export interface ChatActionMessage extends WorkerMessage {
  type: 'chatAction'
  socketPath: string
  id: string
  data: {
    op: 'actions'
    actions: Array<Record<string, unknown>>
  }
}

export interface EndMessage extends WorkerMessage {
  type: 'end'
  socketPath: string
  id: string
}

export interface ErrorMessage extends WorkerMessage {
  type: 'error'
  socketPath: string
  id: string
  error: string
}

export interface SourceHealthMetricMessage {
  type: 'sourceHealthMetric'
  payload: SourceHealthMetricPayload
}

export type WorkerMessageType =
  | ReadyMessage
  | ResultMessage
  | BinaryResultMessage
  | StreamMessage
  | ChatActionMessage
  | EndMessage
  | ErrorMessage
  | SourceHealthMetricMessage

export interface TaskData {
  id: string
  task: TaskType
  payload: TaskPayload
  socketPath: string
}

export type TaskType =
  | 'resolve'
  | 'search'
  | 'unifiedSearch'
  | 'loadLyrics'
  | 'loadMeaning'
  | 'loadChapters'
  | 'loadStream'
  | 'loadLiveChat'
  | 'cancelLiveChat'
  | 'sourceHealthProbe'
  | 'getSources'
  | 'analyzePcm'
  | 'profilerCommand'
  | 'getTrackUrl'
  | 'startLoadStreamTransport'
  | 'startStreamTransport'
  | 'cancelStreamTransport'

export interface BaseTaskPayload {
  decodedTrackInfo?: TrackInfo
}

export interface ResolvePayload extends BaseTaskPayload {
  url: string
}

export interface SearchPayload extends BaseTaskPayload {
  source: string
  query: string
}

export interface UnifiedSearchPayload extends BaseTaskPayload {
  query: string
}

export interface LyricsPayload extends BaseTaskPayload {
  decodedTrackInfo: TrackInfo
  language?: string
}

export interface LoadStreamPayload extends BaseTaskPayload {
  decodedTrackInfo: TrackInfo
  position?: number
  volume?: number
  filters?: Record<string, unknown>
  itag?: number
  passthrough?: boolean
}

export interface LiveChatPayload extends BaseTaskPayload {
  videoId: string
}

export interface CancelChatPayload extends BaseTaskPayload {
  id: string
}

export interface ProfilerPayload extends BaseTaskPayload {
  action: string
  name?: string
  host?: string
  port?: number
  exposeWait?: boolean
}

export type TaskPayload =
  | ResolvePayload
  | SearchPayload
  | UnifiedSearchPayload
  | LyricsPayload
  | LoadStreamPayload
  | LiveChatPayload
  | CancelChatPayload
  | ProfilerPayload
  | BaseTaskPayload

export interface TrackInfo {
  identifier: string
  isSeekable: boolean
  author: string
  length: number
  isStream: boolean
  position: number
  title: string
  uri: string
  artworkUrl: string | null
  isrc: string | null
  sourceName: string
}

export interface TrackUrlResult {
  url?: string
  protocol?: string
  format?: string | { itag?: number; [key: string]: unknown }
  isLive?: boolean
  isEncrypted?: boolean
  newTrack?: {
    info: TrackInfo
  }
  additionalData?: Record<string, unknown>
  exception?: {
    message: string
    severity: string
    cause?: string
  }
}

export interface TrackStreamResult {
  stream?: Readable
  type?: string
  exception?: {
    message: string
    severity: string
    cause?: string
  }
}

export interface LiveChatPollResult {
  actions: Array<Record<string, unknown>>
  timeoutMs: number
}

export interface TrackData {
  encoded: string
  info: TrackInfo
  pluginInfo: Record<string, unknown>
  userData?: unknown
}

export interface NormalizedPlaylistInfo {
  name: string
  selectedTrack: number
  identifier: string | null
  uri: string | null
  artworkUrl: string | null
  author: string | null
  authorUrl: string | null
  sourceName: string | null
  totalTracks: number | null
  loadedTracks: number
  totalDuration: number | null
  loadedDuration: number
  isPartial?: boolean
  isAlbum: boolean
  isExplicit?: boolean
  createdAt?: string
  updatedAt?: string
}

export interface PlaylistInfo {
  name: string
  selectedTrack: number
  identifier?: string | null
  uri?: string | null
  artworkUrl?: string | null
  author?: string | null
  authorUrl?: string | null
  sourceName?: string | null
  totalTracks?: number | null
  loadedTracks?: number
  totalDuration?: number | null
  loadedDuration?: number
  isPartial?: boolean | null
  isAlbum?: boolean | null
  isExplicit?: boolean | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface RawPlaylistInfo extends Partial<PlaylistInfo> {
  name: string
  selectedTrack?: number
  [key: string]: unknown
}

export interface PlaylistPluginInfo extends Record<string, unknown> {
  type?: string
  identifier?: string
  url?: string
  uri?: string
  artworkUrl?: string | null
  author?: string | null
  authorUrl?: string | null
  totalTracks?: number | null
  totalDuration?: number | null
  isAlbum?: boolean
  isPartial?: boolean
  isExplicit?: boolean | null
  createdAt?: string | null
  updatedAt?: string | null
  sourceName?: string | null
}

export interface PlaylistData {
  info: PlaylistInfo
  pluginInfo: PlaylistPluginInfo
  tracks: TrackData[]
}

export interface RawPlaylistData {
  info: RawPlaylistInfo
  pluginInfo?: PlaylistPluginInfo | Record<string, unknown>
  tracks?: TrackData[]
}

export type SourceResult =
  | { loadType: 'track' | 'episode'; data: TrackData }
  | {
      loadType: 'playlist' | 'album' | 'artist' | 'station' | 'podcast' | 'show'
      data: PlaylistData
    }
  | { loadType: 'search'; data: TrackData[] }
  | { loadType: 'empty'; data: Record<string, never> | null }
  | {
      loadType: 'error'
      exception: {
        message: string
        severity?: string
        cause?: string
        errors?: unknown[]
      }
    }

export type SourceResultWithData = Exclude<SourceResult, { loadType: 'error' }>

export interface SourceStreamCapabilities {
  encryptedStream?: boolean
  isMirror?: boolean
  heavyByDefault?: boolean
  protocols?: string[]
  formats?: string[]
  codecs?: string[]
}

export interface SourceInstance {
  dispose?: () => Promise<void> | void
  streamCapabilities?: SourceStreamCapabilities
  setup?: () => Promise<boolean>
  search?: (
    query: string,
    sourceName?: string,
    searchType?: string
  ) => Promise<SourceResult>
  resolve?: (url: string, type?: string) => Promise<SourceResult>
  getTrackUrl?: (
    trackInfo: TrackInfo | TrackInfoExtended,
    itag?: number,
    isRecovering?: boolean
  ) => Promise<TrackUrlResult>
  loadStream?: (
    track: TrackInfo | TrackInfoExtended,
    url: string,
    protocol?: string,
    additionalData?: Record<string, unknown>
  ) => Promise<TrackStreamResult>
  getChapters?: (trackInfo: TrackInfo | TrackInfoExtended) => Promise<unknown[]>
  additionalsSourceName?: string[]
  searchTerms?: string[]
  recommendationTerm?: string[]
  patterns?: RegExp[]
  priority?: number
  isVolProtectedSupport?: boolean
  handleLiveChat?: (socket: unknown, videoId: string) => Promise<unknown>
  liveChat?: {
    getLiveChat: (videoId: string) => Promise<LiveChat | null>
  }
  oauth?: {
    refreshToken?: string | null
    accessToken?: string | null
    tokenExpiry?: number
    cleanup?: () => void
  }
  ytContext?: { client?: { visitorData?: string | null } }
  resolveHoloTrack?: (
    track: {
      info: TrackInfoExtended
      userData?: unknown
      [key: string]: unknown
    },
    options: { fetchChannelInfo?: boolean; resolveExternalLinks?: boolean }
  ) => Promise<{
    info: TrackInfoExtended
    userData?: unknown
    [key: string]: unknown
  } | null>
}

export interface WorkerNodeLink {
  options: NodelinkConfig
  logger: LoggerFn
  sources?: SourceManager
  lyrics?: LyricsManager
  meanings?: MeaningManager
  credentialManager?: CredentialManager
  trackCacheManager?: TrackCacheManager
  routePlanner?: RoutePlannerManager
  proxyManager?: import('../../managers/proxyManager.ts').default
  statsManager?: StatsManager
  pluginManager?: import('../../managers/pluginManager.ts').default | null
  [key: string]: unknown
}

export interface SourceManager {
  hasSource?: (name: string) => boolean
  withSourceLease?: <T>(name: string, operation: () => Promise<T>) => Promise<T>
  startSourceLifecycle?: () => void
  closeSourceLifecycle?: () => Promise<void>
  resolve: (url: string) => Promise<SourceResult>
  search: (source: string, query: string) => Promise<SourceResult>
  unifiedSearch: (query: string) => Promise<SourceResult>
  searchWithDefault: (query: string) => Promise<SourceResult>
  getTrackUrl: (
    track: TrackInfo | TrackInfoExtended,
    itag?: number,
    isRecovering?: boolean,
    isUpscaling?: boolean
  ) => Promise<
    TrackUrlResult & {
      protocol?: string
      format?: string | { itag?: number; [key: string]: unknown }
      trackInfo?: TrackInfoExtended
      additionalData?: Record<string, unknown>
    }
  >
  getTrackStream: (
    track: TrackInfo | TrackInfoExtended,
    url: string,
    protocol?: string,
    additionalData?: Record<string, unknown>
  ) => Promise<
    TrackStreamResult & { type?: string; exception?: { message: string } }
  >
  getChapters: (track: {
    info?: TrackInfo | TrackInfoExtended
  }) => Promise<unknown[]>
  getSource: (name: string) => SourceInstance | null
  loadFolder: () => Promise<void>
  runHealthProbe: (sourceName: string) => Promise<void | false>
  getHealthProbeSources: () => string[]
  sources: Map<string, SourceInstance>
  getEnabledSourceNames: () => string[]
}

export interface YouTubeSource {
  liveChat: {
    getLiveChat: (videoId: string) => Promise<LiveChat | null>
  }
}

export interface LiveChat {
  poll: () => Promise<LiveChatPollResult | null>
}

export interface LyricsManager {
  loadLyrics: (
    track: { info: TrackInfo | TrackInfoExtended },
    language?: string
  ) => Promise<unknown>
  loadFolder: () => Promise<void>
}

export interface MeaningManager {
  loadMeaning: (
    track: { info: TrackInfo | TrackInfoExtended },
    language?: string
  ) => Promise<unknown>
  loadFolder: () => Promise<void>
}

export interface CredentialManager {
  load: () => Promise<void>
  get: <T = unknown>(key: string) => T | null
  getEntry?: <T = unknown>(key: string) => CredentialEntry<T> | null
  set: <T = unknown>(key: string, value: T, ttlMs?: number) => void
  delete?: (key: string) => boolean
  has?: (key: string) => boolean
  clear?: () => void
  forceSave?: () => Promise<void>
  getStats?: () => CredentialManagerStats
}

export interface TrackCacheManager {
  load: () => Promise<void>
  get: <T = unknown>(
    source: string,
    identifier: string,
    options?: { shared?: boolean }
  ) => T | null
  readonly supportsSharedUpdates: boolean
  updateShared: <Value, Result>(
    source: string,
    identifier: string,
    initial: Value,
    update: (value: Value) => Result,
    expiration: (value: Value) => number | null
  ) => Result
  set: (
    source: string,
    identifier: string,
    value: unknown,
    ttlMs?: number
  ) => void
  getEntry?: (
    source: string,
    identifier: string
  ) => TrackCacheEntry<unknown> | null
  delete?: (source: string, identifier: string) => boolean
  forceSave?: () => Promise<void>
}

export interface StatsManager {
  initialize?: () => Promise<void>
  getSnapshot?: () => StatsSnapshot
  incrementApiRequest?: (endpoint: string) => void
  incrementApiError?: (endpoint: string) => void
  incrementSourceSuccess?: (source: string) => void
  incrementSourceFailure?: (source: string) => void
  incrementPlaybackEvent?: (eventType: string) => void
  updateStatsMetrics?: (
    statsData: StatsMetricsPayload,
    workerMetrics?: WorkerMetricsPayload | null
  ) => void
  setVoiceConnections?: (count: number) => void
  setWebsocketConnections?: (count: number) => void
  incrementWebsocketMessage?: (direction: string, opType: string) => void
  incrementSessionResume?: (clientName: string, success: boolean) => void
  setRoutePlannerIps?: (available: number, banned: number) => void
  recordHttpRequestDuration?: (
    endpoint: string,
    method: string | undefined,
    statusCode: number | undefined,
    durationMs: number
  ) => void
  incrementRateLimitHit?: (endpoint: string, ip?: string) => void
  incrementDosProtectionBlock?: (
    ip: string | undefined,
    reason?: string
  ) => void
  incrementWorkerRestart?: (workerId: number | string) => void
  incrementWorkerFailure?: (
    workerId: number | string,
    exitCode?: number | string
  ) => void
  recordCommandExecutionTime?: (
    commandType: string,
    workerId: number | string,
    durationMs: number
  ) => void
  incrementCommandTimeout?: (commandType: string) => void
  incrementCommandRetry?: (commandType: string) => void
  incrementPlayerRestoration?: (workerId: number | string) => void
  incrementPlayerDestruction?: (sessionId: string, reason?: string) => void
  incrementTrackLoad?: (source: string, status: string) => void
  recordTrackLoadDuration?: (source: string, durationMs: number) => void
  incrementStreamError?: (errorType: string, source: string) => void
  incrementPlayerStuck?: (guildId: string, reason: string) => void
  incrementVoiceConnectionError?: (errorType: string) => void
  incrementLyricsRequest?: (provider: string, status: string) => void
  incrementFilterUsage?: (filterType: string) => void
  [key: string]: unknown
}

export interface RoutePlannerManager {
  initialize?: () => Promise<void>
  dispose?: () => void | Promise<void>
  getIP?: () => string | null | undefined
}
