import type { Agent as HttpAgent, IncomingHttpHeaders } from 'node:http'
import type { IncomingHttpHeaders as Http2IncomingHttpHeaders } from 'node:http2'
import type { Agent as HttpsAgent } from 'node:https'
import type { TrackModifierExtension } from './index.types.ts'
import type { StatsManager } from './sources/source.types.ts'

export interface SemverInfo {
  major: number
  minor: number
  patch: number
  prerelease: string[]
  build: string[]
}

export interface GitInfo {
  branch: string
  commit: string
  commitTime: number
}

export interface HttpProxyConfig {
  url: string
  username?: string
  password?: string
  type?: 'reverse' | 'forward'
}

export type HttpRequestHeaders = Record<string, string | number | string[]> & {
  cookie?: string
  Cookie?: string
}

export interface SponsorBlockSegment {
  uuid: string
  start: number
  end: number
  category: string
  actionType: string
  votes: number
  locked: boolean
  videoDuration: number
  description: string
}

export interface HttpRequestOptions {
  signal?: AbortSignal
  method?: string
  headers?: HttpRequestHeaders
  body?: string | Buffer | Uint8Array | Record<string, unknown>
  timeout?: number
  streamOnly?: boolean
  disableBodyCompression?: boolean
  maxRedirects?: number
  shouldFollowRedirect?: (nextUrl: URL, currentUrl: URL) => boolean
  localAddress?: string
  agent?: HttpAgent | HttpsAgent
  _redirectsFollowed?: number
  responseType?: 'buffer'
  maxResponseBodyBytes?: number
  maxRetries?: number
  proxy?: HttpProxyConfig
  network?: {
    proxy?: HttpProxyConfig
  }
}

export type HttpResponseHeaders =
  | IncomingHttpHeaders
  | Http2IncomingHttpHeaders
  | Record<string, string | string[] | number | undefined>

export interface HttpRequestResult {
  statusCode?: number
  headers?: HttpResponseHeaders
  body?: unknown
  stream?: NodeJS.ReadableStream
  finalUrl?: string
  error?: string
}

export interface EncodedTrackInfo {
  title: string
  author: string
  length: number
  identifier: string
  isSeekable: boolean
  isStream: boolean
  uri: string | null
  artworkUrl: string | null
  isrc: string | null
  sourceName: string
  position: number
}

export interface EncodedTrackPayload {
  encoded: string
  info: EncodedTrackInfo
  details: Array<string | null>
  pluginInfo: Record<string, unknown>
  userData: Record<string, unknown>
  messageFlags: number
}

export interface TrackEncodeInput {
  title: string
  author: string
  length: number
  identifier: string
  isSeekable: boolean
  isStream: boolean
  uri: string | null
  artworkUrl?: string | null
  isrc?: string | null
  sourceName: string
  position: number
  details: Array<string | null>
}

export interface RoutePlannerRuntime {
  getIP?: () => string | null | undefined
  banIP?: (ip?: string) => void
  ipBlocks?: Array<unknown>
  bannedIps?: Set<unknown> | Map<unknown, unknown>
}

export interface WorkerStatsSnapshot {
  players?: number
  playingPlayers?: number
  memory?: {
    used?: number
    allocated?: number
  }
  cpu?: {
    nodelinkLoad?: number
  }
  frameStats?: {
    sent?: number
    nulled?: number
    expected?: number
  }
}

export interface WorkerManagerRuntime {
  workerStats: Map<number, WorkerStatsSnapshot>
}

export interface PlayerConnectionRuntime {
  statistics?: VoiceConnectionStats
}

export interface PlayerRuntime {
  connection?: PlayerConnectionRuntime | null
}

export interface SessionRuntime {
  players: {
    players: Map<string, PlayerRuntime>
  }
}

export interface NodelinkRuntime {
  sessions: {
    values: () => IterableIterator<SessionRuntime>
  }
  statistics: {
    players: number
    playingPlayers: number
  }
  workerManager?: WorkerManagerRuntime | null
  extensions?: {
    trackModifiers?: TrackModifierExtension[]
  }
  routePlanner?: RoutePlannerRuntime
  statsManager?: StatsManager
  options?: {
    server?: { cors?: boolean }
  }
}

export interface BestMatchOptions {
  durationTolerance?: number
  allowExplicit?: boolean
  minScore?: number
}

export interface BestMatchTrackInfo {
  title: string
  author: string
  length: number
  uri?: string | null
}

export interface BestMatchCandidate {
  info: BestMatchTrackInfo
}

export interface LoggingRedactionConfig {
  enabled?: boolean
  mode?: 'mask' | 'trace' | 'off'
  ips?: boolean
  tokens?: boolean
  passwords?: boolean
  userPaths?: boolean
  networkInfo?: boolean
  cookies?: boolean
  emails?: boolean
  discordIds?: boolean
  accountInfo?: boolean
}

export interface LoggingConfig {
  level?: 'debug' | 'info' | 'warn' | 'error'
  redaction?: LoggingRedactionConfig
  file?: {
    enabled?: boolean
    path?: string
    rotation?: 'session' | 'hourly' | 'daily'
    ttlDays?: number
    redactSensitive?: boolean
  }
  debug?: Record<string, boolean> & {
    all?: boolean
    network?: boolean
  }
}

export interface ServerFrameStats {
  sent: number
  nulled: number
  deficit: number
  expected: number
}

export interface ServerMemoryStats {
  free: number
  used: number
  allocated: number
  reservable: number
}

export interface ServerCpuStats {
  cores: number
  systemLoad: number
  nodelinkLoad: number
}

export interface ServerStatsPayload {
  players: number
  playingPlayers: number
  uptime: number
  memory: ServerMemoryStats
  cpu: ServerCpuStats
  frameStats: ServerFrameStats | null
}

export interface VoiceConnectionStats {
  packetsSent?: number
  packetsLost?: number
  packetsExpected?: number
}
