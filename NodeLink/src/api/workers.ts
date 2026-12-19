import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type {
  WorkerMetricsEntry,
  WorkerMetricsPayload
} from '../typings/api/stats.types.ts'
import { isLoopbackRequest } from '../utils/clientAddress.ts'
import { sendErrorResponse, sendResponse } from '../utils.ts'

interface WorkersPatchPayload {
  code?: string

  clusterId?: number | string

  id?: number | string

  pid?: number | string
}

interface WorkersEndpointConfig {
  patchEnabled: boolean

  allowExternalPatch: boolean

  code: string
}

interface WorkerProcessInfo {
  pid?: number
}

interface WorkersManagerWorker {
  id: number

  process?: WorkerProcessInfo
}

interface WorkersManagerRuntime {
  workers: WorkersManagerWorker[]

  workersById: Map<number, WorkersManagerWorker>

  workerUniqueId: Map<number, number>

  getWorkerMetrics: () => WorkerMetricsPayload

  removeWorker: (workerId: number) => void
}

interface WorkersRouteRuntime extends ApiNodelinkServer {
  workerManager: WorkersManagerRuntime | null
}

type WorkerListEntry = WorkerMetricsEntry & {
  id: number
}

function getWorkersRuntime(
  nodelink: ApiNodelinkServer
): WorkersRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<WorkersRouteRuntime>

  if (runtime.workerManager === undefined) {
    return null
  }

  return runtime as WorkersRouteRuntime
}

function getEndpointConfig(
  nodelink: WorkersRouteRuntime
): WorkersEndpointConfig {
  const endpoint = nodelink.options.cluster?.endpoint
  const code =
    typeof endpoint?.code === 'string' && endpoint.code.length > 0
      ? endpoint.code
      : ''

  return {
    patchEnabled: endpoint?.patchEnabled === true,
    allowExternalPatch: endpoint?.allowExternalPatch === true,
    code
  }
}

function getPatchPayload(
  body: ApiRequest['body']
): Partial<WorkersPatchPayload> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {}
  }

  return body as Partial<WorkersPatchPayload>
}

function normalizeNumber(value: number | string | undefined): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value
  }

  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isInteger(parsed)) {
      return parsed
    }
  }

  return null
}

function resolveWorkerId(
  manager: WorkersManagerRuntime,
  payload: Partial<WorkersPatchPayload>
): number | null {
  const clusterId = normalizeNumber(payload.clusterId)
  if (clusterId !== null && manager.workersById.has(clusterId)) {
    return clusterId
  }

  const uniqueId = normalizeNumber(payload.id)
  if (uniqueId !== null) {
    for (const [workerId, workerUniqueId] of manager.workerUniqueId.entries()) {
      if (workerUniqueId === uniqueId) {
        return workerId
      }
    }
  }

  const pid = normalizeNumber(payload.pid)
  if (pid !== null) {
    const worker = manager.workers.find((entry) => entry.process?.pid === pid)
    if (worker) {
      return worker.id
    }
  }

  return null
}

function buildWorkerList(metrics: WorkerMetricsPayload): WorkerListEntry[] {
  return Object.entries(metrics).map(([id, data]) => ({
    id: Number(id),
    ...data
  }))
}

function handleGet(
  nodelink: WorkersRouteRuntime,
  req: ApiRequest,
  res: ApiResponse
): void {
  const manager = nodelink.workerManager
  if (!manager) {
    sendResponse(req, res, [], 200)
    return
  }

  sendResponse(req, res, buildWorkerList(manager.getWorkerMetrics()), 200)
}

function handlePatch(
  nodelink: WorkersRouteRuntime,
  req: ApiRequest,
  res: ApiResponse,
  parsedUrl: URL
): void {
  const manager = nodelink.workerManager
  if (!manager) {
    sendErrorResponse(
      req,
      res,
      409,
      'Conflict',
      'Cluster workers are not enabled.',
      parsedUrl.pathname
    )
    return
  }

  const endpointConfig = getEndpointConfig(nodelink)
  if (!endpointConfig.patchEnabled) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Workers patch endpoint is disabled.',
      parsedUrl.pathname
    )
    return
  }

  const isLocal = isLoopbackRequest(req.socket?.remoteAddress, req.headers)
  if (!endpointConfig.allowExternalPatch && !isLocal) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'External access to the workers patch endpoint is blocked.',
      parsedUrl.pathname
    )
    return
  }

  const serverPassword = nodelink.options.server.password
  const authHeader = req.headers?.authorization
  const isServerAuth =
    authHeader === serverPassword || authHeader === `Bearer ${serverPassword}`

  const payload = getPatchPayload(req.body)
  const isCodeAuth =
    typeof endpointConfig.code === 'string' &&
    endpointConfig.code.length > 0 &&
    typeof payload.code === 'string' &&
    payload.code.length > 0 &&
    payload.code === endpointConfig.code

  if (!isServerAuth && !isCodeAuth) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Invalid workers patch code.',
      parsedUrl.pathname
    )
    return
  }

  const workerId = resolveWorkerId(manager, payload)
  if (workerId === null) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Worker identifier is required.',
      parsedUrl.pathname
    )
    return
  }

  const worker = manager.workersById.get(workerId)
  if (!worker) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      'Worker not found.',
      parsedUrl.pathname
    )
    return
  }

  const uniqueId = manager.workerUniqueId.get(workerId) ?? workerId
  const pid = worker.process?.pid ?? null

  manager.removeWorker(workerId)

  sendResponse(
    req,
    res,
    {
      killed: true,
      id: uniqueId,
      clusterId: workerId,
      pid
    },
    200
  )
}

function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  const runtime = getWorkersRuntime(nodelink)

  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Workers runtime contract is incomplete.',
      parsedUrl.pathname
    )
    return
  }

  if (req.method === 'GET') {
    handleGet(runtime, req, res)
    return
  }

  if (req.method === 'PATCH') {
    handlePatch(runtime, req, res, parsedUrl)
    return
  }

  sendErrorResponse(
    req,
    res,
    405,
    'Method Not Allowed',
    'Method must be GET or PATCH.',
    parsedUrl.pathname
  )
}

const workersRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'PATCH']
}

export default workersRoute
