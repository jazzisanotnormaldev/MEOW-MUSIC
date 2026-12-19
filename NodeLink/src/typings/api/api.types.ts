import type { IncomingHttpHeaders } from 'node:http'
import type { NodelinkConfig } from '../config/config.types.ts'

export type ApiHttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'OPTIONS'
  | 'HEAD'
  | 'TRACE'
  | 'CONNECT'

export type ApiHeaders =
  | IncomingHttpHeaders
  | Record<string, string | string[] | undefined>

export interface ApiSocketInfo {
  remoteAddress?: string

  remotePort?: number

  destroy?: () => void
}

export interface ApiRequest {
  method?: string

  url?: string

  headers: ApiHeaders

  socket?: ApiSocketInfo

  body?: unknown

  // biome-ignore lint/suspicious/noExplicitAny: event emitter listener parameters vary by event
  on?: (event: string, listener: (...args: any[]) => void) => void

  // biome-ignore lint/suspicious/noExplicitAny: event emitter listener parameters vary by event
  removeListener?: (event: string, listener: (...args: any[]) => void) => void

  destroy?: () => void
}

export interface ApiResponse {
  statusCode?: number

  headersSent?: boolean

  writeHead(
    status: number,
    headers?: Record<string, string | string[] | number>
  ): void

  setHeader(name: string, value: string | string[] | number): void

  getHeader?: (name: string) => string | string[] | number | undefined

  end(data?: string | Buffer): void

  write?: (data: string | Buffer) => void
}

export type ApiSendResponse = (
  req: ApiRequest,
  res: ApiResponse,
  data: unknown,
  status: number,
  trace?: boolean
) => void

export type ApiRouteHandler = (
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
) => void | Promise<void>

export interface ApiRouteModule {
  handler: ApiRouteHandler

  paths?: string[]

  methods?: ApiHttpMethod[]
}

export interface ApiRouteDefinition {
  handler: ApiRouteHandler

  methods: ApiHttpMethod[]
}

export type ApiDynamicRoute = [RegExp, ApiRouteDefinition]

export interface ApiRouteCollection {
  staticRoutes: Map<string, ApiRouteDefinition>

  dynamicRoutes: ApiDynamicRoute[]
}

export interface ApiRouteModuleEntry {
  file: string

  module: ApiRouteModule
}

export type ApiMiddlewareResult = boolean | undefined

export type ApiMiddlewareExtension = (
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  parsedUrl: URL
) => ApiMiddlewareResult | Promise<ApiMiddlewareResult>

export interface ApiRouteExtension {
  method?: ApiHttpMethod | string

  path: string

  handler: ApiRouteHandler
}

export interface ApiRateLimitResult {
  allowed: boolean

  limit?: number

  remaining?: number

  reset?: number
}

export interface ApiDosProtectionResult {
  allowed: boolean

  status?: number

  message?: string

  delay?: number
}

export interface ApiStatsManager {
  getRegistry: () =>
    | Pick<MetricsRegistry, 'contentType' | 'metrics'>
    | undefined
  incrementApiRequest: (endpoint: string) => void
  incrementApiError: (endpoint: string) => void

  recordHttpRequestDuration: (
    endpoint: string,
    method: string | undefined,
    statusCode: number | undefined,
    durationMs: number
  ) => void

  incrementDosProtectionBlock: (
    remoteAddress: string | undefined,
    reason?: string
  ) => void

  incrementRateLimitHit: (
    endpoint: string,
    remoteAddress: string | undefined
  ) => void
}

export interface ApiDosProtectionManager {
  check: (req: ApiRequest) => ApiDosProtectionResult

  recordAuthFailure: (rawAddress?: string | null) => boolean

  incrementActiveSockets: (rawAddress?: string | null) => boolean

  decrementActiveSockets: (rawAddress?: string | null) => void

  isIpBlocked: (rawAddress?: string | null) => boolean

  blockIp: (rawAddress: string, durationMs: number, broadcast?: boolean) => void
}

export interface ApiRateLimitManager {
  check: (req: ApiRequest, parsedUrl: URL) => ApiRateLimitResult

  checkUpgrade: (req: ApiRequest, parsedUrl: URL) => ApiRateLimitResult
}

export interface ApiExtensions {
  routes?: ApiRouteExtension[]

  middlewares?: ApiMiddlewareExtension[]
}

export interface ApiNodelinkServer {
  options: NodelinkConfig

  extensions?: ApiExtensions

  statsManager: ApiStatsManager

  rateLimitManager: ApiRateLimitManager

  dosProtectionManager: ApiDosProtectionManager

  admissionManager: import('../../managers/admissionManager.ts').default
}
import type MetricsRegistry from '../../managers/metricsRegistry.ts'
