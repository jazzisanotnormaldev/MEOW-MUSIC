import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { StatsSnapshot } from '../typings/api/stats.types.ts'
import type {
  NodelinkRuntime,
  ServerStatsPayload
} from '../typings/utils.types.ts'
import { getStats } from '../utils.ts'

type StatsRouteStatsManager = ApiNodelinkServer['statsManager'] & {
  getSnapshot: () => StatsSnapshot
}

type StatsRouteRuntime = NodelinkRuntime & {
  statsManager: StatsRouteStatsManager
}

interface StatsResponse extends ServerStatsPayload {
  detailedStats: StatsSnapshot
}

function getStatsRuntime(
  nodelink: ApiNodelinkServer
): StatsRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer &
    Partial<NodelinkRuntime> & {
      statsManager?: StatsRouteStatsManager
    }

  if (!runtime.statsManager) {
    return null
  }

  if (typeof runtime.statsManager.getSnapshot !== 'function') {
    return null
  }

  if (!runtime.sessions || typeof runtime.sessions.values !== 'function') {
    return null
  }

  if (!runtime.statistics) {
    return null
  }

  return runtime as StatsRouteRuntime
}

function buildStatsResponse(nodelink: StatsRouteRuntime): StatsResponse {
  const payload = getStats(nodelink)
  const detailedStats = nodelink.statsManager.getSnapshot()

  return {
    ...payload,
    detailedStats
  }
}

function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse
): void {
  const runtime = getStatsRuntime(nodelink)

  if (!runtime) {
    sendResponse(
      req,
      res,
      {
        timestamp: Date.now(),
        status: 500,
        error: 'Internal Server Error',
        message: 'Stats runtime contract is incomplete.',
        path: req.url ?? '/v4/stats'
      },
      500
    )
    return
  }

  sendResponse(req, res, buildStatsResponse(runtime), 200)
}

const statsRoute: ApiRouteModule = {
  handler
}

export default statsRoute
