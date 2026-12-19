import process from 'node:process'
import type {
  ApiDosProtectionResult,
  ApiRequest
} from '../typings/api/api.types.ts'
import type {
  DosProtectionConfig,
  DosProtectionEntry
} from '../typings/api/dosProtection.types.ts'
import { logger } from '../utils.ts'

type DosProtectionContext = {
  options?: {
    dosProtection?: Partial<DosProtectionConfig>
    api?: {
      dosProtection?: Partial<DosProtectionConfig>
      [key: string]: unknown
    }
    security?: {
      dosProtection?: Partial<DosProtectionConfig>
      [key: string]: unknown
    }
  }
}

interface AuthFailureEntry {
  count: number
  lastReset: number
  blockedUntil: number
}

const DEFAULT_CONFIG: DosProtectionConfig = {
  enabled: true,
  thresholds: {
    burstRequests: 50,
    timeWindowMs: 10000,
    warnRatio: 0.5,
    maxEntries: 10000
  },
  mitigation: {
    action: 'reject',
    blockDurationMs: 300000,
    backoffMultiplier: 2,
    maxBlockDurationMs: 2400000
  },
  maxConcurrentConnectionsPerIp: 25,
  authProtection: {
    enabled: true,
    maxFailures: 5,
    timeWindowMs: 60000,
    banDurationMs: 900000
  },
  syncCluster: true,
  ipv6SubnetMask: 64,
  ignore: {
    userIds: [],
    guildIds: [],
    ips: [],
    paths: []
  },
  trustProxy: false,
  trustedProxies: []
}

const MIN_CLEANUP_INTERVAL_MS = 1000
const MAX_CLEANUP_INTERVAL_MS = 60000
const DEFAULT_BLOCK_MESSAGE = 'Forbidden'

export default class DosProtectionManager {
  private readonly nodelink: DosProtectionContext
  private config: DosProtectionConfig
  private ipRequestCounts: Map<string, DosProtectionEntry>
  private activeSockets: Map<string, number>
  private authFailures: Map<string, AuthFailureEntry>
  private cleanupInterval: NodeJS.Timeout | null

  constructor(nodelink: DosProtectionContext) {
    this.nodelink = nodelink
    this.config = this._resolveConfig(
      nodelink.options?.api?.dosProtection ??
        nodelink.options?.security?.dosProtection ??
        nodelink.options?.dosProtection
    )
    this.ipRequestCounts = new Map()
    this.activeSockets = new Map()
    this.authFailures = new Map()

    this.cleanupInterval = setInterval(
      () => this._cleanup(),
      this._resolveCleanupInterval()
    )
    this.cleanupInterval?.unref?.()
  }

  check(req: ApiRequest): ApiDosProtectionResult {
    const isEnabled = this.config.enabled
    if (!isEnabled) {
      return { allowed: true }
    }

    const remoteAddress = this._resolveRemoteAddress(req)
    if (!remoteAddress) {
      return { allowed: true }
    }

    const shouldBypass = this._shouldIgnore(req, remoteAddress)
    if (shouldBypass) {
      return { allowed: true }
    }

    const now = Date.now()
    const entry = this._getOrCreateEntry(remoteAddress, now)

    const isCurrentlyBlocked = now < entry.blockedUntil
    if (isCurrentlyBlocked) {
      logger('warn', 'DosProtection', `Blocked IP ${remoteAddress} rejected.`)
      return this._buildBlockedResult(req)
    }

    const authEntry = this.authFailures.get(remoteAddress)
    const isAuthBanned = Boolean(authEntry && now < authEntry.blockedUntil)
    if (isAuthBanned) {
      logger(
        'warn',
        'DosProtection',
        `Auth-jailed IP ${remoteAddress} rejected.`
      )
      return this._buildBlockedResult(req)
    }

    const burstCapacity = this.config.thresholds.burstRequests
    const timeWindowMs = this.config.thresholds.timeWindowMs
    const elapsed = Math.max(0, now - entry.lastRefill)
    const refillRate = burstCapacity / timeWindowMs
    const replenishedTokens = Math.min(
      burstCapacity,
      entry.tokens + elapsed * refillRate
    )

    entry.tokens = replenishedTokens
    entry.lastRefill = now
    entry.lastSeen = now

    this.ipRequestCounts.delete(remoteAddress)
    this.ipRequestCounts.set(remoteAddress, entry)

    const hasAvailableTokens = entry.tokens >= 1
    if (!hasAvailableTokens) {
      entry.strikes += 1
      const blockDuration = this._calculateBlockDuration(entry.strikes)
      entry.blockedUntil = now + blockDuration

      logger(
        'warn',
        'DosProtection',
        `IP ${remoteAddress} exceeded burst limit (${burstCapacity} reqs/${timeWindowMs}ms). Blocking for ${blockDuration}ms.`
      )

      this._broadcastClusterBlock(remoteAddress, blockDuration)
      return this._buildBlockedResult(req)
    }

    entry.tokens -= 1
    return { allowed: true }
  }

  recordAuthFailure(rawAddress?: string | null): boolean {
    const isAuthProtectionEnabled = this.config.authProtection?.enabled === true
    if (!isAuthProtectionEnabled) {
      return false
    }

    const remoteAddress = this._normalizeIp(rawAddress)
    if (!remoteAddress) {
      return false
    }

    const now = Date.now()
    const maxFailures = this.config.authProtection?.maxFailures ?? 5
    const windowMs = this.config.authProtection?.timeWindowMs ?? 60000
    const banDurationMs = this.config.authProtection?.banDurationMs ?? 900000

    let authEntry = this.authFailures.get(remoteAddress)
    if (!authEntry) {
      authEntry = { count: 0, lastReset: now, blockedUntil: 0 }
      this.authFailures.set(remoteAddress, authEntry)
    }

    const isWindowExpired = now - authEntry.lastReset > windowMs
    if (isWindowExpired) {
      authEntry.count = 0
      authEntry.lastReset = now
    }

    authEntry.count += 1

    const isThresholdBreached = authEntry.count >= maxFailures
    if (isThresholdBreached) {
      authEntry.blockedUntil = now + banDurationMs
      logger(
        'warn',
        'DosProtection',
        `IP ${remoteAddress} exceeded auth failure limit (${authEntry.count}/${maxFailures}). Jailing for ${banDurationMs}ms.`
      )
      this.blockIp(remoteAddress, banDurationMs, true)
      return true
    }

    return false
  }

  incrementActiveSockets(rawAddress?: string | null): boolean {
    if (!this.config.enabled) return true
    const maxSockets = this.config.maxConcurrentConnectionsPerIp ?? 256
    if (maxSockets <= 0) return true
    const remoteAddress = this._normalizeIp(rawAddress)
    if (!remoteAddress) {
      return true
    }

    const currentCount = this.activeSockets.get(remoteAddress) ?? 0

    const isLimitExceeded = currentCount >= maxSockets
    if (isLimitExceeded) {
      logger(
        'warn',
        'DosProtection',
        `IP ${remoteAddress} exceeded max concurrent sockets (${currentCount}/${maxSockets}). Dropping connection.`
      )
      return false
    }

    this.activeSockets.set(remoteAddress, currentCount + 1)
    return true
  }

  decrementActiveSockets(rawAddress?: string | null): void {
    const remoteAddress = this._normalizeIp(rawAddress)
    if (!remoteAddress) {
      return
    }

    const currentCount = this.activeSockets.get(remoteAddress) ?? 0
    const nextCount = Math.max(0, currentCount - 1)

    const hasNoSocketsLeft = nextCount === 0
    if (hasNoSocketsLeft) {
      this.activeSockets.delete(remoteAddress)
      return
    }

    this.activeSockets.set(remoteAddress, nextCount)
  }

  isIpBlocked(rawAddress?: string | null): boolean {
    const remoteAddress = this._normalizeIp(rawAddress)
    if (!remoteAddress) {
      return false
    }

    const now = Date.now()
    const entry = this.ipRequestCounts.get(remoteAddress)
    const isEntryBlocked = Boolean(entry && now < entry.blockedUntil)
    if (isEntryBlocked) {
      return true
    }

    const authEntry = this.authFailures.get(remoteAddress)
    const isAuthBlocked = Boolean(authEntry && now < authEntry.blockedUntil)
    return isAuthBlocked
  }

  blockIp(
    rawAddress: string,
    durationMs: number,
    broadcast: boolean = true
  ): void {
    const remoteAddress = this._normalizeIp(rawAddress)
    if (!remoteAddress) {
      return
    }

    const now = Date.now()
    const entry = this._getOrCreateEntry(remoteAddress, now)
    entry.blockedUntil = now + durationMs
    entry.strikes += 1

    if (broadcast) {
      this._broadcastClusterBlock(remoteAddress, durationMs)
    }
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
      this.cleanupInterval = null
    }
    this.ipRequestCounts.clear()
    this.activeSockets.clear()
    this.authFailures.clear()
  }

  private _broadcastClusterBlock(ip: string, durationMs: number): void {
    const shouldSync = this.config.syncCluster === true
    if (!shouldSync) {
      return
    }

    const hasSendMethod = Boolean(process.send)
    if (hasSendMethod) {
      process.send?.({
        type: 'ipBlock',
        ip,
        durationMs
      })
    }
  }

  private _buildBlockedResult(req: ApiRequest): ApiDosProtectionResult {
    const mitigationAction = this.config.mitigation.action ?? 'reject'

    switch (mitigationAction) {
      case 'destroy':
        req.socket?.destroy?.()
        return {
          allowed: false,
          status: 403,
          message: DEFAULT_BLOCK_MESSAGE
        }
      case 'reject':
        return {
          allowed: false,
          status: 429,
          message: 'Too Many Requests'
        }
      default:
        return {
          allowed: false,
          status: 429,
          message: 'Too Many Requests'
        }
    }
  }

  private _resolveConfig(
    config?: Partial<DosProtectionConfig>
  ): DosProtectionConfig {
    const thresholds =
      config?.thresholds ?? ({} as Partial<DosProtectionConfig['thresholds']>)
    const mitigation =
      config?.mitigation ?? ({} as Partial<DosProtectionConfig['mitigation']>)
    const authProtection =
      config?.authProtection ??
      ({} as Partial<NonNullable<DosProtectionConfig['authProtection']>>)

    return {
      enabled: config?.enabled ?? DEFAULT_CONFIG.enabled,
      thresholds: {
        burstRequests: Math.max(
          1,
          Number(
            thresholds.burstRequests ?? DEFAULT_CONFIG.thresholds.burstRequests
          )
        ),
        timeWindowMs: Math.max(
          1000,
          Number(
            thresholds.timeWindowMs ?? DEFAULT_CONFIG.thresholds.timeWindowMs
          )
        ),
        warnRatio: thresholds.warnRatio ?? DEFAULT_CONFIG.thresholds.warnRatio,
        maxEntries: Math.max(
          100,
          Number(thresholds.maxEntries ?? DEFAULT_CONFIG.thresholds.maxEntries)
        )
      },
      mitigation: {
        action: mitigation.action ?? DEFAULT_CONFIG.mitigation.action,
        blockDurationMs: Math.max(
          1000,
          Number(
            mitigation.blockDurationMs ??
              DEFAULT_CONFIG.mitigation.blockDurationMs
          )
        ),
        backoffMultiplier:
          mitigation.backoffMultiplier ??
          DEFAULT_CONFIG.mitigation.backoffMultiplier,
        maxBlockDurationMs:
          mitigation.maxBlockDurationMs ??
          DEFAULT_CONFIG.mitigation.maxBlockDurationMs,
        delayMs: 0
      },
      maxConcurrentConnectionsPerIp: Math.max(
        0,
        Number(
          config?.maxConcurrentConnectionsPerIp ??
            DEFAULT_CONFIG.maxConcurrentConnectionsPerIp
        )
      ),
      authProtection: {
        enabled:
          authProtection.enabled ?? DEFAULT_CONFIG.authProtection?.enabled,
        maxFailures: Math.max(1, authProtection.maxFailures ?? 5),
        timeWindowMs: Math.max(1000, authProtection.timeWindowMs ?? 60000),
        banDurationMs: Math.max(1000, authProtection.banDurationMs ?? 900000)
      },
      syncCluster: config?.syncCluster ?? DEFAULT_CONFIG.syncCluster,
      ipv6SubnetMask: config?.ipv6SubnetMask ?? 64,
      ignore: {
        userIds:
          config?.ignore?.userIds ?? DEFAULT_CONFIG.ignore?.userIds ?? [],
        guildIds:
          config?.ignore?.guildIds ?? DEFAULT_CONFIG.ignore?.guildIds ?? [],
        ips: config?.ignore?.ips ?? DEFAULT_CONFIG.ignore?.ips ?? [],
        paths: config?.ignore?.paths ?? DEFAULT_CONFIG.ignore?.paths ?? []
      },
      trustProxy: config?.trustProxy ?? DEFAULT_CONFIG.trustProxy,
      trustedProxies:
        config?.trustedProxies ?? DEFAULT_CONFIG.trustedProxies ?? []
    }
  }

  private _resolveCleanupInterval(): number {
    const interval = this.config.thresholds.timeWindowMs
    const clamped = Math.min(interval, MAX_CLEANUP_INTERVAL_MS)
    return Math.max(clamped, MIN_CLEANUP_INTERVAL_MS)
  }

  private _shouldIgnore(req: ApiRequest, remoteAddress: string): boolean {
    const ignore = this.config.ignore
    if (!ignore) return false

    const isIpIgnored = Boolean(ignore.ips?.includes(remoteAddress))
    if (isIpIgnored) return true

    const userId = this._getHeaderValue(req.headers, 'user-id')
    const isUserIgnored = Boolean(userId && ignore.userIds?.includes(userId))
    if (isUserIgnored) return true

    const guildId = this._extractGuildId(req.url)
    const isGuildIgnored = Boolean(
      guildId && ignore.guildIds?.includes(guildId)
    )
    if (isGuildIgnored) return true

    const pathList = ignore.paths ?? []
    const isPathIgnored = Boolean(
      req.url && pathList.some((path) => req.url?.startsWith(path))
    )
    return isPathIgnored
  }

  private _resolveRemoteAddress(req: ApiRequest): string | null {
    const socketAddress = req.socket?.remoteAddress

    const trustProxyEnabled = this.config.trustProxy === true
    if (!trustProxyEnabled) {
      return this._normalizeIp(socketAddress)
    }

    const headers = req.headers
    const cfConnectingIp = this._getHeaderValue(headers, 'cf-connecting-ip')
    const trueClientIp = this._getHeaderValue(headers, 'true-client-ip')
    const xRealIp = this._getHeaderValue(headers, 'x-real-ip')
    const forwardedFor = this._getHeaderValue(headers, 'x-forwarded-for')

    const proxyCandidate =
      cfConnectingIp ??
      trueClientIp ??
      xRealIp ??
      forwardedFor?.split(',')?.[0]?.trim() ??
      socketAddress

    return this._normalizeIp(proxyCandidate)
  }

  private _normalizeIp(ip: string | undefined | null): string | null {
    if (!ip) return null
    let normalized = ip.trim()
    if (!normalized) return null

    const hasIpv4MappedPrefix = normalized.startsWith('::ffff:')
    if (hasIpv4MappedPrefix) {
      normalized = normalized.slice(7)
    }

    const hasBrackets = normalized.startsWith('[') && normalized.endsWith(']')
    if (hasBrackets) {
      normalized = normalized.slice(1, -1)
    }

    const isIpv6 = normalized.includes(':')
    if (isIpv6) {
      return this._maskIpv6(normalized)
    }

    return normalized || null
  }

  private _maskIpv6(ipv6: string): string {
    const segments = ipv6.split(':')
    const maskSize = this.config.ipv6SubnetMask ?? 64

    const segmentCount = Math.min(8, Math.max(1, Math.floor(maskSize / 16)))
    const prefix = segments.slice(0, segmentCount).join(':')
    return `${prefix}::/${maskSize}`
  }

  private _getHeaderValue(
    headers: ApiRequest['headers'],
    name: string
  ): string | undefined {
    const raw = headers[name] ?? headers[name.toLowerCase()]
    const isArray = Array.isArray(raw)
    return isArray ? raw[0] : raw
  }

  private _extractGuildId(url?: string): string | null {
    if (!url) return null
    const match = url.match(/\/players\/(\d+)/)
    return match?.[1] ?? null
  }

  private _getOrCreateEntry(ip: string, now: number): DosProtectionEntry {
    const existing = this.ipRequestCounts.get(ip)
    if (existing) {
      return existing
    }

    const burstCapacity = this.config.thresholds.burstRequests
    const entry: DosProtectionEntry = {
      tokens: burstCapacity,
      lastRefill: now,
      lastSeen: now,
      blockedUntil: 0,
      strikes: 0
    }
    this.ipRequestCounts.set(ip, entry)
    this._enforceMaxEntries()
    return entry
  }

  private _calculateBlockDuration(strikes: number): number {
    const base = this.config.mitigation.blockDurationMs
    const multiplier = this.config.mitigation.backoffMultiplier ?? 2
    const max = this.config.mitigation.maxBlockDurationMs ?? base * 8
    const duration = base * multiplier ** Math.max(0, strikes - 1)
    return Math.min(duration, max)
  }

  private _cleanup(): void {
    const now = Date.now()
    const timeWindowMs = this.config.thresholds.timeWindowMs
    const pruneThreshold = timeWindowMs * 3

    for (const [ip, data] of this.ipRequestCounts.entries()) {
      const isUnblocked = now > data.blockedUntil
      const isIdle = now - data.lastSeen > pruneThreshold

      if (isUnblocked && isIdle) {
        this.ipRequestCounts.delete(ip)
      }
    }

    for (const [ip, data] of this.authFailures.entries()) {
      const isUnblocked = now > data.blockedUntil
      const isIdle = now - data.lastReset > pruneThreshold

      if (isUnblocked && isIdle) {
        this.authFailures.delete(ip)
      }
    }

    this._enforceMaxEntries()
  }

  private _enforceMaxEntries(): void {
    const maxEntries = this.config.thresholds.maxEntries ?? 10000
    const isExceeded = this.ipRequestCounts.size > maxEntries
    if (!isExceeded) return

    const overflowCount = this.ipRequestCounts.size - maxEntries
    const iterator = this.ipRequestCounts.keys()

    for (let i = 0; i < overflowCount; i++) {
      const oldestKey = iterator.next().value
      if (!oldestKey) break
      this.ipRequestCounts.delete(oldestKey)
    }
  }
}
