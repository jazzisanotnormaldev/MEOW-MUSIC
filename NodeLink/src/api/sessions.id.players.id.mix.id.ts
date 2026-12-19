import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import { logger, sendErrorResponse } from '../utils.ts'

interface MixItemPlayerManager {
  updateMix: (
    guildId: string,
    mixId: string,
    volume: number
  ) => Promise<boolean>

  removeMix: (guildId: string, mixId: string) => Promise<boolean>
}

type MixItemSession = Omit<Session, 'players'> & {
  players: MixItemPlayerManager
}

interface MixItemRuntime extends ApiNodelinkServer {
  sessions: {
    get: (id: string) => MixItemSession | undefined
  }
}

interface MixItemPathParams {
  sessionId: string

  guildId: string

  mixId: string
}

interface UpdateMixPayload {
  volume: number
}

function getMixItemRuntime(nodelink: ApiNodelinkServer): MixItemRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<MixItemRuntime>

  if (!runtime.sessions || typeof runtime.sessions.get !== 'function') {
    return null
  }

  return runtime as MixItemRuntime
}

function getPathParams(parsedUrl: URL): MixItemPathParams | null {
  const pathParts = parsedUrl.pathname.split('/')
  const sessionId = pathParts[3]
  const guildId = pathParts[5]
  const mixId = pathParts[7]

  if (!sessionId || !guildId || !mixId) {
    return null
  }

  if (!/^\d{17,20}$/.test(guildId)) {
    return null
  }

  return {
    sessionId,
    guildId,
    mixId
  }
}

function getUpdateMixPayload(
  body: ApiRequest['body']
): UpdateMixPayload | null {
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as UpdateMixPayload
      return getUpdateMixPayload(parsed)
    } catch {
      return null
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const payload = body as Partial<UpdateMixPayload>
  if (
    typeof payload.volume !== 'number' ||
    !Number.isFinite(payload.volume) ||
    payload.volume < 0 ||
    payload.volume > 1
  ) {
    return null
  }

  return {
    volume: payload.volume
  }
}

async function handleUpdateMix(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: MixItemPathParams,
  runtime: MixItemRuntime,
  parsedUrl: URL
): Promise<void> {
  const payload = getUpdateMixPayload(req.body)
  if (!payload) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Invalid parameters',
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    const session = runtime.sessions.get(pathParams.sessionId)
    if (!session) {
      sendErrorResponse(
        req,
        res,
        404,
        'Session not found',
        'Session not found',
        parsedUrl.pathname
      )
      return
    }

    const updated = await session.players.updateMix(
      pathParams.guildId,
      pathParams.mixId,
      payload.volume
    )

    if (!updated) {
      sendErrorResponse(
        req,
        res,
        404,
        'Mix not found',
        'Mix not found',
        parsedUrl.pathname
      )
      return
    }

    logger(
      'debug',
      'MixAPI',
      `Updated mix ${pathParams.mixId} volume to ${payload.volume} for guild ${pathParams.guildId}`
    )

    res.writeHead(204)
    res.end()
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Error updating mix'
    logger('error', 'MixAPI', `Error updating mix: ${errorMessage}`)
    sendErrorResponse(
      req,
      res,
      500,
      errorMessage,
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

async function handleDeleteMix(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: MixItemPathParams,
  runtime: MixItemRuntime,
  parsedUrl: URL
): Promise<void> {
  try {
    const session = runtime.sessions.get(pathParams.sessionId)
    if (!session) {
      sendErrorResponse(
        req,
        res,
        404,
        'Session not found',
        'Session not found',
        parsedUrl.pathname
      )
      return
    }

    const removed = await session.players.removeMix(
      pathParams.guildId,
      pathParams.mixId
    )

    if (!removed) {
      sendErrorResponse(
        req,
        res,
        404,
        'Mix not found',
        'Mix not found',
        parsedUrl.pathname
      )
      return
    }

    logger(
      'debug',
      'MixAPI',
      `Removed mix ${pathParams.mixId} for guild ${pathParams.guildId}`
    )

    res.writeHead(204)
    res.end()
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Error removing mix'
    logger('error', 'MixAPI', `Error removing mix: ${errorMessage}`)
    sendErrorResponse(
      req,
      res,
      500,
      errorMessage,
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getMixItemRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Mix runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const pathParams = getPathParams(parsedUrl)
  if (!pathParams) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Invalid path parameters',
      parsedUrl.pathname,
      true
    )
    return
  }

  if (req.method === 'PATCH') {
    await handleUpdateMix(req, res, pathParams, runtime, parsedUrl)
    return
  }

  if (req.method === 'DELETE') {
    await handleDeleteMix(req, res, pathParams, runtime, parsedUrl)
    return
  }

  sendErrorResponse(
    req,
    res,
    405,
    'Method Not Allowed',
    'Method Not Allowed',
    parsedUrl.pathname
  )
}

const mixItemRoute: ApiRouteModule = {
  handler,
  methods: ['PATCH', 'DELETE']
}

export default mixItemRoute
