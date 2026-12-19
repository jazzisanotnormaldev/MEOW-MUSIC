import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { RoutePlannerIpBlockEntry } from '../typings/api/routeplanner.types.ts'
import { sendErrorResponse, sendResponse } from '../utils.ts'

interface RoutePlannerConfigRuntime {
  bannedIpCooldown?: number

  ipBlocks?: RoutePlannerIpBlockEntry[]

  strategy?: string
}

interface RoutePlannerRuntimeManager {
  bannedIps: Map<string, number>

  ipBlocks: Array<{
    cidr: string
  }>

  config: RoutePlannerConfigRuntime

  freeIP: (address: string) => void

  freeAll: () => void
}

interface RoutePlannerRuntime extends ApiNodelinkServer {
  routePlanner: RoutePlannerRuntimeManager
}

interface FreeAddressPayload {
  address: string
}

interface FailingAddressEntry {
  failingAddress: string

  failingTimestamp: number

  failingTime: string
}

interface RoutePlannerStatusResponse {
  class: 'BalancingIpRoutePlanner'

  details: {
    ipBlock: {
      type: 'Inet4Address' | 'Inet6Address'

      size: number
    }

    failingAddresses: FailingAddressEntry[]

    strategy: string

    currentAddress: null

    blockIndex: null

    ipIndex: null
  }
}

type RoutePlannerMethodHandler = (
  nodelink: RoutePlannerRuntime,
  req: ApiRequest,
  res: ApiResponse
) => void

type RoutePlannerRouteTable = Record<
  string,
  Partial<Record<'GET' | 'POST', RoutePlannerMethodHandler>>
>

function getRoutePlannerRuntime(
  nodelink: ApiNodelinkServer
): RoutePlannerRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<RoutePlannerRuntime>

  if (!runtime.routePlanner) {
    return null
  }

  return runtime as RoutePlannerRuntime
}

function getFreeAddressPayload(
  body: ApiRequest['body']
): FreeAddressPayload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const payload = body as Partial<FreeAddressPayload>
  if (
    typeof payload.address !== 'string' ||
    payload.address.trim().length === 0
  ) {
    return null
  }

  return {
    address: payload.address
  }
}

function getFirstBlockCidr(
  ipBlocks: RoutePlannerIpBlockEntry[] | undefined
): string | null {
  const first = ipBlocks?.[0]
  if (typeof first === 'string') return first
  if (first && typeof first === 'object' && typeof first.cidr === 'string') {
    return first.cidr
  }
  return null
}

function buildStatusResponse(
  nodelink: RoutePlannerRuntime
): RoutePlannerStatusResponse {
  const routePlanner = nodelink.routePlanner
  const now = Date.now()
  const failingAddresses: FailingAddressEntry[] = []

  for (const [ip, expiry] of routePlanner.bannedIps.entries()) {
    if (now < expiry) {
      const cooldown = routePlanner.config.bannedIpCooldown ?? 600000
      const failingTimestamp = expiry - cooldown
      failingAddresses.push({
        failingAddress: ip,
        failingTimestamp,
        failingTime: new Date(failingTimestamp).toString()
      })
    }
  }

  return {
    class: 'BalancingIpRoutePlanner',
    details: {
      ipBlock: {
        type: getFirstBlockCidr(routePlanner.config.ipBlocks)?.includes(':')
          ? 'Inet6Address'
          : 'Inet4Address',
        size: routePlanner.ipBlocks.length
      },
      failingAddresses,
      strategy: routePlanner.config.strategy ?? 'RotateOnBan',
      currentAddress: null,
      blockIndex: null,
      ipIndex: null
    }
  }
}

function getStatus(
  nodelink: RoutePlannerRuntime,
  req: ApiRequest,
  res: ApiResponse
): void {
  sendResponse(req, res, buildStatusResponse(nodelink), 200)
}

function freeAddress(
  nodelink: RoutePlannerRuntime,
  req: ApiRequest,
  res: ApiResponse
): void {
  const payload = getFreeAddressPayload(req.body)

  if (!payload) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'The address field is required.',
      req.url ?? '/v4/routeplanner/free/address'
    )
    return
  }

  nodelink.routePlanner.freeIP(payload.address)
  res.writeHead(204)
  res.end()
}

function freeAll(
  nodelink: RoutePlannerRuntime,
  _req: ApiRequest,
  res: ApiResponse
): void {
  nodelink.routePlanner.freeAll()
  res.writeHead(204)
  res.end()
}

const routes: RoutePlannerRouteTable = {
  '/v4/routeplanner/status': {
    GET: getStatus
  },
  '/v4/routeplanner/free/address': {
    POST: freeAddress
  },
  '/v4/routeplanner/free/all': {
    POST: freeAll
  }
}

function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  const runtime = getRoutePlannerRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Route planner runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const route = routes[parsedUrl.pathname]
  const method =
    req.method === 'GET' || req.method === 'POST' ? req.method : null

  if (route && method) {
    const methodHandler = route[method]
    if (methodHandler) {
      methodHandler(runtime, req, res)
      return
    }
  }

  sendErrorResponse(
    req,
    res,
    404,
    'Not Found',
    'The requested route planner endpoint was not found.',
    parsedUrl.pathname
  )
}

const routePlannerRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'POST'],
  paths: [
    '/v4/routeplanner/status',
    '/v4/routeplanner/free/address',
    '/v4/routeplanner/free/all'
  ]
}

export default routePlannerRoute
