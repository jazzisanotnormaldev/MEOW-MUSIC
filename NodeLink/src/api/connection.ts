import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule
} from '../typings/api/api.types.ts'
import type {
  ConnectionMetrics,
  ConnectionStatus
} from '../typings/voice/connection.types.ts'
import { sendResponse } from '../utils.ts'

interface ConnectionManagerRuntime {
  status: ConnectionStatus

  metrics: ConnectionMetrics
}

interface ConnectionRouteRuntime extends ApiNodelinkServer {
  connectionManager: ConnectionManagerRuntime | null
}

interface ConnectionEnabledResponse {
  status: ConnectionStatus

  metrics: ConnectionMetrics
}

interface ConnectionDisabledResponse {
  status: 'disabled'

  metrics: null

  reason: 'connection_manager_unavailable_in_this_process'
}

function getConnectionRuntime(
  nodelink: ApiNodelinkServer
): ConnectionRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer &
    Partial<ConnectionRouteRuntime>

  if (runtime.connectionManager === undefined) {
    return null
  }

  return runtime as ConnectionRouteRuntime
}

function buildDisabledResponse(): ConnectionDisabledResponse {
  return {
    status: 'disabled',
    metrics: null,
    reason: 'connection_manager_unavailable_in_this_process'
  }
}

function buildEnabledResponse(
  connectionManager: ConnectionManagerRuntime
): ConnectionEnabledResponse {
  return {
    status: connectionManager.status,
    metrics: connectionManager.metrics
  }
}

function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse
): void {
  const runtime = getConnectionRuntime(nodelink)

  if (!runtime) {
    sendResponse(
      req,
      res,
      {
        timestamp: Date.now(),
        status: 500,
        error: 'Internal Server Error',
        message: 'Connection runtime contract is incomplete.',
        path: req.url ?? '/v4/connection'
      },
      500
    )
    return
  }

  if (!runtime.connectionManager) {
    sendResponse(req, res, buildDisabledResponse(), 200)
    return
  }

  sendResponse(req, res, buildEnabledResponse(runtime.connectionManager), 200)
}

const connectionRoute: ApiRouteModule = {
  handler
}

export default connectionRoute
