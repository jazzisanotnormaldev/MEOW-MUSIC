export type AdmissionOperation =
  | 'PLAYER_PLAY'
  | 'PLAYER_STOP'
  | 'PLAYER_PAUSE'
  | 'PLAYER_SEEK'
  | 'PLAYER_VOLUME'
  | 'PLAYER_FILTERS'
  | 'PLAYER_VOICE'
  | 'PLAYER_GET'
  | 'PLAYER_DESTROY'
  | 'LOAD_TRACKS'
  | 'LOAD_STREAM'
  | 'LOAD_LYRICS'
  | 'DECODE_TRACK'
  | 'ENCODE_TRACK'
  | 'AI_MEANING'
  | 'SESSION_UPGRADE'
  | 'SESSION_UPDATE'
  | 'SESSION_PLAYERS_LIST'
  | 'GROUPS_OP'
  | 'METADATA_GET'
  | 'GENERIC_REST'

export type AdmissionResourceType =
  | 'audio_pipeline'
  | 'decoder'
  | 'dsp_filters'
  | 'external_source'
  | 'session_pool'
  | 'network_io'
  | 'metadata'

export type AdmissionScope = 'operation' | 'guild' | 'session' | 'ip'

export type AdmissionAction = 'allow' | 'limit' | 'quarantine' | 'drop'

export interface AdmissionContext {
  ip: string | null

  sessionId: string | null

  guildId: string | null

  userId: string | null

  transport: 'http' | 'ws-upgrade' | 'ws-message'

  operation: AdmissionOperation

  cost: number

  resource: AdmissionResourceType

  authenticated: boolean

  pathname: string

  method: string
}

export interface AdmissionDecision {
  allowed: boolean

  action: AdmissionAction

  scope: AdmissionScope

  status: number

  message: string

  retryAfterSeconds: number

  remainingTokens?: number

  capacityLimit?: number

  resetTimestamp?: number

  releaseConcurrency?: () => void
}

export interface GuildAdmissionState {
  tokens: number

  lastRefill: number

  score: number

  lastScoreUpdate: number

  consecutiveViolations: number

  activeConcurrency: number

  quarantineUntil: number

  lastSeen: number

  last429Timestamp: number
}

export interface SessionAdmissionState {
  tokens: number

  lastRefill: number

  score: number

  lastScoreUpdate: number

  consecutiveViolations: number

  activePlayers: number

  playerCreates: number

  playerDestroys: number

  churnWindowReset: number

  ewmaRate: number

  lastEwmaUpdate: number

  currentIntervalRequests: number

  quarantineUntil: number

  lastSeen: number

  lastResumeTimestamp: number

  resumeCount: number

  warmupUntil: number

  warmupChurnBudget: number

  reconciliationWindowReset: number

  reconciliationGrantsInWindow: number

  stablePlayersBaseline: number
}

export interface IpAdmissionState {
  tokens: number

  lastRefill: number

  score: number

  lastScoreUpdate: number

  consecutiveViolations: number

  activeSockets: number

  authFailures: number

  authWindowReset: number

  ewmaRate: number

  lastEwmaUpdate: number

  currentIntervalRequests: number

  blockedUntil: number

  lastSeen: number
}

export interface GuildAdmissionConfig {
  baseCapacity: number

  refillRatePerSecond: number

  maxConcurrency: number

  quarantineScoreThreshold: number

  quarantineRecoveryThreshold: number

  quarantineDurationMs: number

  scoreDecayHalfLifeSeconds: number

  maxGuildStates: number
}

export interface SessionAdmissionConfig {
  baseCapacity: number

  tokensPerActivePlayer: number

  refillRatePerSecond: number

  quarantineScoreThreshold: number

  quarantineDurationMs: number

  maxPlayerChurnPerMinute: number

  anomalyBurstMultiplier: number

  refillRatePerPlayerPerSecond: number

  reconciliationMultiplier: number

  organicGrowthFactor: number

  organicGrowthFloor: number

  flappingThresholdMs: number

  warmupDurationMs: number

  maxReconciliationsPerWindow: number

  reconciliationWindowMs: number
}

export interface IpAdmissionConfig {
  baseCapacity: number

  refillRatePerSecond: number

  maxConcurrentSockets: number

  maxProxySockets: number

  ipv6SubnetMask: number

  blockScoreThreshold: number

  blockDurationMs: number

  backoffMultiplier: number

  maxBlockDurationMs: number

  authProtection: {
    enabled: boolean
    maxFailures: number
    windowMs: number
    banDurationMs: number
  }
}

export interface GlobalAdmissionConfig {
  baseCapacity: number

  refillRatePerSecond: number
}

export interface AdmissionConfig {
  enabled: boolean

  trustProxy: boolean

  trustedProxies: string[]

  guild: GuildAdmissionConfig

  session: SessionAdmissionConfig

  global: GlobalAdmissionConfig

  ip: IpAdmissionConfig

  operationCosts?: Partial<Record<AdmissionOperation, number>>

  ignore?: {
    ips?: string[]
    userIds?: string[]
    guildIds?: string[]
    sessionIds?: string[]
    paths?: string[]
  }
}
