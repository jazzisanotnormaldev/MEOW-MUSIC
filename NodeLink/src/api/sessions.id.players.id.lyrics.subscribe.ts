import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import { logger, sendErrorResponse } from '../utils.ts'

interface LyricsSubscriptionPlayerManager {
  subscribeLyrics: (
    guildId: string,
    skipTrackSource: boolean | undefined
  ) => Promise<void>

  unsubscribeLyrics: (guildId: string) => Promise<void>
}

type LyricsSubscriptionSession = Omit<Session, 'players'> & {
  players: LyricsSubscriptionPlayerManager
}

interface LyricsSubscriptionRuntime extends ApiNodelinkServer {
  sessions: {
    get: (id: string) => LyricsSubscriptionSession | undefined
  }
}

interface LyricsSubscriptionPathParams {
  sessionId: string

  guildId: string
}

function getLyricsSubscriptionRuntime(
  nodelink: ApiNodelinkServer
): LyricsSubscriptionRuntime | null {
  const runtime = nodelink as ApiNodelinkServer &
    Partial<LyricsSubscriptionRuntime>

  if (!runtime.sessions || typeof runtime.sessions.get !== 'function') {
    return null
  }

  return runtime as LyricsSubscriptionRuntime
}

function getPathParams(parsedUrl: URL): LyricsSubscriptionPathParams | null {
  const pathParts = parsedUrl.pathname.split('/')
  const sessionId = pathParts[3]
  const guildId = pathParts[5]

  if (!sessionId || !guildId) {
    return null
  }

  if (!/^\d{17,20}$/.test(guildId)) {
    return null
  }

  return {
    sessionId,
    guildId
  }
}

function getSkipTrackSource(parsedUrl: URL): boolean | undefined | null {
  const rawValue = parsedUrl.searchParams.get('skipTrackSource')
  if (rawValue === null) {
    return undefined
  }

  if (rawValue === 'true') {
    return true
  }

  if (rawValue === 'false') {
    return false
  }

  return null
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getLyricsSubscriptionRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Lyrics subscription runtime contract is incomplete.',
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

  if (!session.players) {
    sendErrorResponse(
      req,
      res,
      500,
      'Player manager not initialized',
      'Player manager not initialized',
      parsedUrl.pathname
    )
    return
  }

  if (req.method === 'POST') {
    const skipTrackSource = getSkipTrackSource(parsedUrl)
    if (skipTrackSource === null) {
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
      await session.players.subscribeLyrics(pathParams.guildId, skipTrackSource)
      res.writeHead(204)
      res.end()
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Error subscribing to lyrics'
      logger(
        'error',
        'LyricsAPI',
        `Error subscribing to lyrics: ${errorMessage}`
      )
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
    return
  }

  if (req.method === 'DELETE') {
    try {
      await session.players.unsubscribeLyrics(pathParams.guildId)
      res.writeHead(204)
      res.end()
    } catch (error) {
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Error unsubscribing from lyrics'
      logger(
        'error',
        'LyricsAPI',
        `Error unsubscribing from lyrics: ${errorMessage}`
      )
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

const lyricsSubscriptionRoute: ApiRouteModule = {
  handler,
  methods: ['POST', 'DELETE']
}

export default lyricsSubscriptionRoute
