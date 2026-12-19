export interface DosProtectionThresholds {
  burstRequests: number

  timeWindowMs: number

  warnRatio?: number

  maxEntries?: number
}

export interface DosProtectionMitigation {
  action?: 'reject' | 'destroy'

  blockDurationMs: number

  backoffMultiplier?: number

  maxBlockDurationMs?: number

  delayMs?: number
}

export interface DosProtectionAuth {
  enabled?: boolean

  maxFailures?: number

  timeWindowMs?: number

  banDurationMs?: number
}

export interface DosProtectionIgnore {
  userIds?: string[]

  guildIds?: string[]

  ips?: string[]

  paths?: string[]
}

export interface DosProtectionConfig {
  enabled: boolean

  thresholds: DosProtectionThresholds

  mitigation: DosProtectionMitigation

  maxConcurrentConnectionsPerIp?: number

  authProtection?: DosProtectionAuth

  syncCluster?: boolean

  ipv6SubnetMask?: number

  trustedProxies?: string[]

  ignore?: DosProtectionIgnore

  trustProxy?: boolean
}

export interface DosProtectionEntry {
  tokens: number

  lastRefill: number

  lastSeen: number

  blockedUntil: number

  strikes: number

  count?: number

  lastReset?: number
}
