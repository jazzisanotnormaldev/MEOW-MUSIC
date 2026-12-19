export interface EndpointCounters {
  [key: string]: number | undefined

  others?: number
}

export interface ApiStatsCounters {
  requests: EndpointCounters

  errors: EndpointCounters
}

export interface SourceStatsEntry {
  success: number

  failure: number
}

export interface PlaybackStats {
  events: Record<string, number>
}

export interface StatsSnapshot {
  api: ApiStatsCounters

  sources: Record<string, SourceStatsEntry>

  playback: PlaybackStats
}

export interface MemoryStats {
  free?: number
  used?: number
  allocated?: number
  reservable?: number
}

export interface CpuStats {
  cores?: number
  systemLoad?: number
  nodelinkLoad?: number
}

export interface FrameStats {
  sent?: number
  nulled?: number
  deficit?: number
  expected?: number
}

export interface StatsMetricsPayload {
  players?: number
  playingPlayers?: number
  uptime?: number
  memory?: MemoryStats
  cpu?: CpuStats
  frameStats?: FrameStats | null
}

export interface WorkerStatsPayload {
  players?: number
  playingPlayers?: number
  voiceConnections?: number
  commandQueueLength?: number
  cpu?: {
    nodelinkLoad?: number
  }
  memory?: {
    used?: number
    allocated?: number
  }
  eventLoopLag?: number
  eventLoopLagP50?: number
  eventLoopLagP95?: number
  eventLoopLagP99?: number
  stuckRecoveries?: number
  frameStats?: FrameStats
}

export interface WorkerMetricsEntry {
  clusterId?: number
  pid?: number
  stats: WorkerStatsPayload
  health?: boolean
  uptime?: number
}

export interface WorkerMetricsPayload {
  [workerId: string]: WorkerMetricsEntry
}
