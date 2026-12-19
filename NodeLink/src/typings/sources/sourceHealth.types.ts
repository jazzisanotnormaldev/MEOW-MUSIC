
export type SourceHealthStatus =
  | 'unknown'
  | 'idle'
  | 'healthy'
  | 'degraded'
  | 'unavailable'
  | 'rate_limited'
  | 'restricted'
  | 'misconfigured'

export type SourceHealthReason =
  | 'internal_api_unavailable'
  | 'high_latency'
  | 'high_jitter'
  | 'rate_limited'
  | 'regional_restriction'
  | 'protection_challenge'
  | 'authentication_failure'
  | 'service_timeout'
  | 'consecutive_failures'
  | 'unconfigured'
  | null

export type SourceHealthAction =
  | 'use_fallback'
  | 'disable_temporarily'
  | 'prefer_alternative'
  | 'reduce_requests'
  | 'disable'
  | 'resume'
  | null

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN'

export interface SourceLatencyMetrics {
  p50: number
  p95: number
  jitter: number
  average?: number
}

export interface SourceHealthEntry {
  status: SourceHealthStatus
  reason?: SourceHealthReason
  message?: string
  recommendedAction?: SourceHealthAction
  latency?: SourceLatencyMetrics
  successRate?: number
  circuitBreaker?: CircuitBreakerState
  totalRequests?: number
  consecutiveFailures?: number
  lastActivityAt?: number | null
  lastSuccessAt?: number | null
  lastFailureAt?: number | null
}

export interface CircuitBreakerConfig {
  enabled: boolean
  resetTimeoutMs: number
  maxResetTimeoutMs?: number
  backoffMultiplier?: number
  halfOpenMaxAttempts?: number
}

export interface ActiveProbeConfig {
  enabled: boolean
  startupProbe?: boolean
  maxConcurrent?: number
  intervalMs?: number
}

export interface SourceHealthConfig {
  enabled: boolean
  observationWindowSize?: number
  minObservations?: number
  idleThresholdMs?: number
  degradedLatencyThresholdMs?: number
  degradedJitterThresholdMs?: number
  consecutiveFailureThreshold?: number
  failureRateThreshold?: number
  relativeLatencyMultiplier?: number
  circuitBreaker?: CircuitBreakerConfig
  activeProbes?: ActiveProbeConfig
  websocketNotifications?: boolean
  sources?: Record<string, Partial<SourceHealthConfig>>
}

export interface SourceHealthSnapshotPayload {
  op: 'event'
  type: 'SourceHealthSnapshotEvent'
  sources: Record<string, SourceHealthEntry>
  timestamp?: number
}

export interface SourceHealthChangePayload {
  op: 'event'
  type: 'SourceHealthChangeEvent'
  source: string
  previousStatus: SourceHealthStatus
  status: SourceHealthStatus
  reason: SourceHealthReason
  message: string
  recommendedAction: SourceHealthAction
  timestamp: number
  latency?: SourceLatencyMetrics
  successRate?: number
}

export interface SourceHealthSummary {
  total: number
  healthy: number
  degraded: number
  unavailable: number
  rate_limited: number
  restricted: number
  misconfigured: number
  idle: number
  unknown: number
}

export interface SourceHealthApiResponse {
  enabled: boolean
  timestamp: number
  summary: SourceHealthSummary
  sources: Record<string, SourceHealthEntry>
  probe: {
    enabled: boolean
    intervalMs: number
    nextRunAt: number | null
    lastRunAt: number | null
    running: boolean
    currentSources: Array<{ source: string; startedAt: number }>
    nextSources: string[]
    eligibleSources: number
  }
}

export interface SourceHealthMetricPayload {
  sourceName: string
  success: boolean
  duration: number
  error?: string
  httpStatus?: number | null
}
