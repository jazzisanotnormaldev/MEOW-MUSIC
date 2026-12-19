import type { PlayerCommandResponse } from '../managers/playerManager.ts'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import type {
  PlayerSponsorBlockState,
  SponsorBlockSegment
} from '../typings/playback/player.types.ts'
import { sendErrorResponse } from '../utils.ts'

interface SponsorBlockPlayerManager {
  getSponsorBlock: (
    guildId: string
  ) => Promise<PlayerSponsorBlockState | PlayerCommandResponse>

  updateSponsorBlock: (
    guildId: string,
    updates: Partial<
      Omit<PlayerSponsorBlockState, 'segments' | 'lastSkippedUuid'>
    >
  ) => Promise<PlayerCommandResponse | undefined>

  setSponsorBlockSegments: (
    guildId: string,
    segments: SponsorBlockSegment[]
  ) => Promise<PlayerCommandResponse | undefined>

  clearSponsorBlock: (
    guildId: string
  ) => Promise<PlayerCommandResponse | undefined>
}

type SponsorBlockSession = Omit<Session, 'players'> & {
  players: SponsorBlockPlayerManager
}

interface SponsorBlockRuntime extends ApiNodelinkServer {
  sessions: {
    get: (id: string) => SponsorBlockSession | undefined
  }
}

interface SponsorBlockPathParams {
  sessionId: string

  guildId: string
}

function getSponsorBlockRuntime(
  nodelink: ApiNodelinkServer
): SponsorBlockRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<SponsorBlockRuntime>

  if (!runtime.sessions || typeof runtime.sessions.get !== 'function') {
    return null
  }

  return runtime as SponsorBlockRuntime
}

function getPathParams(parsedUrl: URL): SponsorBlockPathParams | null {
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

async function handleGetSponsorBlock(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: SponsorBlockPathParams,
  runtime: SponsorBlockRuntime,
  sendResponse: ApiSendResponse
): Promise<void> {
  const session = runtime.sessions.get(pathParams.sessionId)
  if (!session) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      "The provided sessionId doesn't exist.",
      req.url || ''
    )
    return
  }

  try {
    const state = await session.players.getSponsorBlock(pathParams.guildId)
    sendResponse(req, res, state, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Player not found'
    sendErrorResponse(req, res, 404, 'Not Found', errorMessage, req.url || '')
  }
}

async function handleSponsorBlockUpdate(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: SponsorBlockPathParams,
  runtime: SponsorBlockRuntime,
  sendResponse: ApiSendResponse
): Promise<void> {
  const session = runtime.sessions.get(pathParams.sessionId)
  if (!session) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      "The provided sessionId doesn't exist.",
      req.url || ''
    )
    return
  }

  const { guildId } = pathParams
  try {
    let result: PlayerCommandResponse | undefined
    if (req.method === 'PATCH') {
      const body = req.body as Partial<PlayerSponsorBlockState>
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendErrorResponse(
          req, res, 400, 'Bad Request', 'Invalid body', req.url || ''
        )
        return
      }
      result = await session.players.updateSponsorBlock(guildId, {
        enabled: body.enabled,
        categories: body.categories,
        actionTypes: body.actionTypes,
        skipMarginMs: body.skipMarginMs
      })
    } else {
      const body = req.body as { segments: SponsorBlockSegment[] }
      if (!Array.isArray(body?.segments)) {
        sendErrorResponse(
          req, res, 400, 'Bad Request', 'Invalid segments array', req.url || ''
        )
        return
      }
      result = await session.players.setSponsorBlockSegments(
        guildId,
        body.segments
      )
    }

    if (result && 'status' in result && result.status !== 200) {
      sendErrorResponse(
        req,
        res,
        result.status || 500,
        'Internal Server Error',
        result.message || 'Operation failed',
        req.url || ''
      )
      return
    }

    sendResponse(req, res, await session.players.getSponsorBlock(guildId), 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Player not found'
    sendErrorResponse(req, res, 404, 'Not Found', errorMessage, req.url || '')
  }
}

async function handleDeleteSponsorBlock(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: SponsorBlockPathParams,
  runtime: SponsorBlockRuntime
): Promise<void> {
  const session = runtime.sessions.get(pathParams.sessionId)
  if (!session) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      "The provided sessionId doesn't exist.",
      req.url || ''
    )
    return
  }

  try {
    await session.players.clearSponsorBlock(pathParams.guildId)
    res.writeHead(204)
    res.end()
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Player not found'
    sendErrorResponse(req, res, 404, 'Not Found', errorMessage, req.url || '')
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getSponsorBlockRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'SponsorBlock runtime contract is incomplete.',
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

  if (req.method === 'GET') {
    await handleGetSponsorBlock(req, res, pathParams, runtime, sendResponse)
    return
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    await handleSponsorBlockUpdate(req, res, pathParams, runtime, sendResponse)
    return
  }

  if (req.method === 'DELETE') {
    await handleDeleteSponsorBlock(req, res, pathParams, runtime)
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

const sponsorBlockRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'POST', 'PATCH', 'DELETE']
}

export default sponsorBlockRoute
