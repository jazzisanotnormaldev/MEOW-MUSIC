import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import { logger, sendErrorResponse } from '../utils.ts'

interface SessionPatchPayload {
  resuming?: boolean

  timeout?: number
}

interface SessionPatchResponse {
  resuming: boolean

  timeout: number
}

interface SessionRouteRuntime extends ApiNodelinkServer {
  sessions: {
    get: (id: string) => Session | undefined
  }
}

function getSessionRuntime(
  nodelink: ApiNodelinkServer
): SessionRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<SessionRouteRuntime>

  if (!runtime.sessions || typeof runtime.sessions.get !== 'function') {
    return null
  }

  return runtime as SessionRouteRuntime
}

function getSessionIdFromPath(parsedUrl: URL): string | null {
  const parts = parsedUrl.pathname.split('/')
  const sessionId = parts[3]
  return sessionId ? sessionId : null
}

function getSessionPatchPayload(
  body: ApiRequest['body']
): SessionPatchPayload | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const payload = body as SessionPatchPayload

  if (payload.resuming !== undefined && typeof payload.resuming !== 'boolean') {
    return null
  }

  if (payload.timeout !== undefined) {
    if (!Number.isFinite(payload.timeout) || payload.timeout < 0) {
      return null
    }
  }

  return payload
}

function applySessionPatch(
  session: Session,
  payload: SessionPatchPayload
): SessionPatchResponse {
  if (payload.resuming !== undefined) {
    session.resuming = payload.resuming
  }

  if (payload.timeout !== undefined) {
    session.timeout = payload.timeout
  }

  return {
    resuming: session.resuming,
    timeout: session.timeout
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getSessionRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Session runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const sessionId = getSessionIdFromPath(parsedUrl)
  if (!sessionId) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Session identifier is required.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const session = runtime.sessions.get(sessionId)
  if (!session) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      "The provided sessionId doesn't exist.",
      parsedUrl.pathname
    )
    return
  }

  const payload = getSessionPatchPayload(req.body)
  if (!payload) {
    const errorMessage = 'Invalid PATCH payload'
    logger(
      'warn',
      'Session',
      `Invalid PATCH payload for session ${sessionId}: ${errorMessage}`
    )
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      errorMessage,
      parsedUrl.pathname
    )
    return
  }

  logger(
    'debug',
    'Session',
    `Received PATCH for session ${sessionId}:`,
    payload
  )

  const response = applySessionPatch(session, payload)

  logger('debug', 'Session', `Updated session ${sessionId}:`, response)
  sendResponse(req, res, response, 200)
}

const sessionRoute: ApiRouteModule = {
  handler,
  methods: ['PATCH']
}

export default sessionRoute
