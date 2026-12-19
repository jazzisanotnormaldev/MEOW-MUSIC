export type ConnectionStatus =
  | 'unknown'
  | 'good'
  | 'average'
  | 'bad'
  | 'disconnected'

export interface ConnectionSpeedMetrics {
  bps: number
  kbps: number
  mbps: number
}

export interface ConnectionEndpoint {
  name: string
  url: string
  expectedSizeBytes?: number
}

export interface NetworkInfo {
  isConnected: boolean
  connectionType: 'wifi' | 'ethernet' | 'mobile' | 'unknown'
  wifiName?: string
  ipAddress?: string
  gateway?: string
  dnsServers?: string[]
  interfaceName?: string
}

export interface ConnectivityTestResult {
  isOnline: boolean
  host?: string
  latencyMs?: number
  error?: string
}

export interface PingResult {
  host: string
  alive: boolean
  minMs?: number
  maxMs?: number
  avgMs?: number
  packetLoss?: number
  error?: string
}

export interface ConnectionMetrics {
  speed?: ConnectionSpeedMetrics
  downloadedBytes?: number
  durationSeconds?: number
  latencyMs?: number
  endpoint?: ConnectionEndpoint
  dns?: ConnectivityTestResult
  ping?: PingResult
  network?: NetworkInfo
  error?: string
  timestamp: number
}

export interface ConnectionConfig {
  logAllChecks?: boolean
  interval?: number
  timeout?: number
  thresholds?: {
    bad?: number
    average?: number
  }
  testEndpoints?: ConnectionEndpoint[]
  dnsHosts?: string[]
  pingHosts?: string[]
  maxDownloadBytes?: number
  maxTestDurationMs?: number
}
