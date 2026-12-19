export interface RateLimitRule {
  maxRequests: number

  timeWindowMs: number
}

export interface RateLimitIgnore {
  userIds?: string[]

  guildIds?: string[]

  ips?: string[]

  paths?: string[]
}

export interface RateLimitConfig {
  enabled: boolean

  global: RateLimitRule

  perIp: RateLimitRule

  perUserId?: RateLimitRule

  perGuildId?: RateLimitRule

  upgrade?: RateLimitRule

  routeWeights?: Record<string, number>

  defaultCost?: number

  ipv6SubnetMask?: number

  ignorePaths?: string[]

  ignore?: RateLimitIgnore

  trustProxy?: boolean

  trustedProxies?: string[]

  maxEntries?: number
}

export interface RateLimitEntry {
  tokens: number

  lastRefill: number

  lastSeen: number

  requests?: number[]

  head?: number
}
