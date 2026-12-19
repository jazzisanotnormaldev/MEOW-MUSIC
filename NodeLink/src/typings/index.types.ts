import type { EventEmitter } from 'node:events'
import type * as http from 'node:http'
import type WebSocketServer from '@performanc/pwsl-server'
import type { ServerWebSocket } from 'bun'
import type {
  ApiMiddlewareExtension,
  ApiRouteExtension
} from './api/api.types.ts'
import type { NodelinkConfig } from './config/config.types.ts'
import type { ClientInfo } from './shared.types.ts'

export interface BunSocketData {
  clientInfo: ClientInfo

  sessionId: string | null

  reqHeaders: http.IncomingHttpHeaders

  remoteAddress: string

  url: string

  wrapper?: IBunSocketWrapper

  pathname?: string

  eventName?: string

  routeId?: string | null

  releaseCapacity?: () => void
}

export interface IBunSocketWrapper extends EventEmitter {
  ws: ServerWebSocket<BunSocketData>

  remoteAddress: string

  send(data: string | Buffer): boolean

  ping(data?: string | Buffer): boolean

  close(code?: number, reason?: string): void

  terminate(): void

  _handleMessage(message: string | Buffer): void

  _handleClose(code: number, reason: string): void
}

export type NodelinkServerType =
  | import('bun').Server<BunSocketData>
  | http.Server
  | null

export type NodelinkSocketType = EventEmitter | WebSocketServer | null

export interface GitInfo {
  branch: string

  commit: string

  commitTime: number

  tag?: string
}

export interface NodelinkStatistics {
  players: number

  playingPlayers: number
}

export interface NodelinkExtensions {
  sources: Map<string, SourceExtension>

  filters: Map<string, FilterExtension>

  routes: RouteExtension[]

  middlewares: ApiMiddlewareExtension[]

  trackModifiers: TrackModifierExtension[]

  wsInterceptors: WebSocketInterceptorExtension[]

  audioInterceptors: AudioInterceptorExtension[]

  playerInterceptors: PlayerInterceptorExtension[]

  [key: string]: unknown
}

export interface SourceSearchOptions {
  limit?: number

  offset?: number

  [key: string]: string | number | boolean | undefined
}

export interface SourceSearchResult {
  type: 'track' | 'playlist' | 'album' | 'artist'

  tracks: TrackData[]

  info?: PlaylistInfo
}

export interface PlaylistInfo {
  name: string
  selectedTrack?: number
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
  isPartial?: boolean
  isAlbum?: boolean
  isExplicit?: boolean | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface SourceExtension {
  name: string

  search: (
    query: string,
    options?: SourceSearchOptions
  ) => Promise<SourceSearchResult>

  loadTrack?: (identifier: string) => Promise<TrackData>
}

export interface FilterOptions {
  intensity?: number

  [key: string]: string | number | boolean | undefined
}

export interface FilterExtension {
  name: string

  apply: (data: Buffer, options?: FilterOptions) => Buffer | Promise<Buffer>

  audioCapabilities?: import('../playback/processing/audioContract.ts').AudioCapabilities

  [key: string]:
    | string
    | number
    | boolean
    | import('../playback/processing/audioContract.ts').AudioCapabilities
    | undefined
    | ((data: Buffer, options?: FilterOptions) => Buffer | Promise<Buffer>)
}

export interface HttpRequest {
  method: string

  url: string

  headers: http.IncomingHttpHeaders

  body?: string | Buffer
}

export interface HttpResponse {
  status: (code: number) => HttpResponse

  send: (
    data: string | Buffer | Record<string, string | number | boolean | null>
  ) => void

  json: (
    data: Record<
      string,
      string | number | boolean | null | (string | number | boolean)[]
    >
  ) => void
}

export interface RouteExtension extends ApiRouteExtension {}

export type TrackModifierExtension = (data: TrackData) => void

export type ParsedWebSocketData =
  | string
  | Buffer
  | {
      op: string
      guildId?: string
      track?: string | TrackData
      position?: number
      paused?: boolean
      volume?: number
      filters?: Record<string, number | boolean>
      [key: string]:
        | string
        | number
        | boolean
        | TrackData
        | Record<string, number | boolean>
        | undefined
    }

export interface WebSocketSocket {
  send: (data: string | Buffer) => boolean

  close: (code?: number, reason?: string) => void
}

export type WebSocketInterceptorExtension = (
  nodelink: NodelinkServer,
  socket: WebSocketSocket,
  data: ParsedWebSocketData,
  clientInfo: ClientInfo
) => Promise<boolean | undefined>

export type AudioInterceptorExtension =
  (() => import('node:stream').Transform) & {
    audioCapabilities?: import('../playback/processing/audioContract.ts').AudioCapabilities
  }

export type Player = import('../managers/playerManager.ts').ManagedPlayer

export type ManagedPlayer = import('../managers/playerManager.ts').ManagedPlayer

export interface EventData {
  guildId: string

  track?: TrackData | null

  [key: string]: string | number | boolean | TrackData | null | undefined
}

export type PlayerInterceptorExtension =
  import('../managers/playerManager.ts').PlayerInterceptor

export interface TrackData {
  encoded?: string

  info?: {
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

  pluginInfo?: Record<string, string | number | boolean>

  [key: string]:
    | string
    | number
    | boolean
    | Record<string, string | number | boolean | null>
    | null
    | undefined
}

export interface VoiceFrameHeader {
  guildId: string

  userId: string

  sequence: number

  timestamp: number
}

export interface VoiceFrame {
  guildId: string

  userId: string

  pcm: Buffer

  sampleRate: number

  channels: number

  format: string

  timestamp: number
}

export interface VoiceConnection {
  guildId: string

  channelId: string

  connected: boolean

  statistics: {
    packetsSent: number

    packetsLost: number

    packetsExpected: number
  }

  sendAudio: (data: Buffer) => void

  disconnect: () => void
}

export interface SessionSocket {
  guildId?: string

  remoteAddress?: string

  id?: string

  send: (data: string | Buffer) => boolean

  ping?: (data?: string | Buffer) => boolean

  sendFrame?: (
    frame: Buffer,
    options?: { len: number; fin: boolean; opcode: number }
  ) => void

  close: (code?: number, reason?: string) => void

  destroy?: () => void

  on: (
    event: string,
    listener: (...args: (string | Buffer | number)[]) => void
  ) => void
}

export type PlayerManagerInstance =
  import('../managers/playerManager.ts').default

export interface Session {
  id: string

  userId?: string | string[]

  socket: SessionSocket | null

  players: PlayerManagerInstance

  groups: import('../managers/groupManager.ts').default

  eventQueue: string[]

  resuming: boolean

  isPaused: boolean

  clientInfo: ClientInfo

  timeout: number

  timeoutFuture: NodeJS.Timeout | null
  queueOrSend: (data: string) => void
}

export interface RequestShim {
  method?: string

  url?: string

  headers: Record<string, string | string[]>

  socket?: {
    remoteAddress?: string
  }

  _endCb?: () => void

  on?: (event: string, cb: (data: Buffer) => void) => void
}

export interface ResponseShim {
  _status: number

  _headers: http.OutgoingHttpHeaders

  _body: (string | Buffer)[]

  writeHead(status: number, headers?: Record<string, string | string[]>): void

  setHeader(name: string, value: string | string[]): void

  getHeader(name: string): string | string[] | undefined

  end(data?: string | Buffer): void

  write(data: string | Buffer): void
}

export type PropertyValidator<T = string | number | boolean | string[]> = (
  value: T
) => boolean

export interface ConfigLoadError {
  code?: string

  message: string

  stack?: string
}

export interface VoiceRelayConfig {
  enabled: boolean

  format: 'pcm' | 'opus'

  sendFrame: (frame: Buffer) => void

  logger: (level: string, category: string, message: string) => void
}

export interface VoiceRelay {
  attach?: (connection: VoiceConnection, guildId: string) => void

  processVoicePacket?: (guildId: string, userId: string, data: Buffer) => void

  stop?: () => void
}

export type PlayerManagerConstructor =
  typeof import('../managers/playerManager.ts').default

export interface Worker {
  id: number

  process: {
    pid: number

    send?: (message: WorkerMessage) => void
  }

  ready: boolean
}

export interface WorkerMessage {
  type: 'playerCommand' | 'init' | 'shutdown'

  sessionId?: string

  guildId?: string

  command?: string

  args?: (
    | string
    | number
    | boolean
    | Record<string, string | number | boolean>
  )[]
}

export interface WorkerMetrics {
  workerId: number

  players: number

  playingPlayers: number

  frameStats?: {
    sent: number

    nulled: number

    expected: number
  }

  memory?: {
    used: number
    allocated: number
  }

  cpu?: {
    nodelinkLoad: number
  }
}

export interface ConnectionManagerContext {
  options: {
    connection?: import('./voice/connection.types.ts').ConnectionConfig
    network?: {
      connection?: import('./voice/connection.types.ts').ConnectionConfig
    }
  }

  sessions?: {
    values: () => IterableIterator<{
      socket: {
        send: (data: string | Buffer) => boolean
      } | null
      players: {
        players: Map<string, { guildId: string }>
      }
    }>
  }
}

export interface NodelinkServer {
  options: NodelinkConfig

  logger: typeof import('../utils.ts').logger

  statsManager: import('../managers/statsManager.ts').default

  sources: import('../managers/sourceManager.ts').default | null

  sourceHealthManager?:
    | import('../managers/sourceHealthManager.ts').default
    | null

  lyrics: import('../managers/lyricsManager.ts').default | null

  meanings?: import('../managers/meaningManager.ts').default | null

  voiceRelay?: import('./voice/voice.types.ts').VoiceRelay | null

  sessions: import('../managers/sessionManager.ts').default

  pluginManager?: import('../managers/pluginManager.ts').default | null

  workerManager: import('../managers/workerManager.ts').default | null

  statistics: NodelinkStatistics

  voiceSockets: Map<string, Set<SessionSocket>>

  extensions?: NodelinkExtensions
}

export interface StartOptions {
  isClusterPrimary?: boolean

  isClusterWorker?: boolean
}
