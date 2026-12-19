import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import type {
  PlayerTrack,
  TrackInfoExtended
} from '../typings/playback/player.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

interface MixConfig {
  enabled?: boolean

  defaultVolume?: number

  maxLayersMix?: number

  autoCleanup?: boolean
}

interface MixAddResult {
  id: string

  track: PlayerTrack

  volume: number
}

interface MixState {
  id: string

  track: PlayerTrack

  volume: number

  position: number

  startTime: number
}

interface MixCollectionPlayerManager {
  addMix: (
    guildId: string,
    trackPayload: PlayerTrack,
    volume: number | null
  ) => Promise<MixAddResult>

  getMixes: (guildId: string) => Promise<MixState[]>
}

type MixCollectionSession = Omit<Session, 'players'> & {
  players: MixCollectionPlayerManager
}

interface MixCollectionRuntime extends ApiNodelinkServer {
  options: ApiNodelinkServer['options'] & {
    mix?: MixConfig
  }

  sessions: {
    get: (id: string) => MixCollectionSession | undefined
  }
}

interface MixCollectionPathParams {
  sessionId: string

  guildId: string
}

interface MixCreateTrackInput {
  encoded?: string | null
}

interface CreateMixPayload {
  track: MixCreateTrackInput

  volume?: number
}

interface CreateMixResponse {
  id: string

  track: PlayerTrack

  volume: number
}

interface GetMixesResponse {
  mixes: MixState[]
}

function getMixCollectionRuntime(
  nodelink: ApiNodelinkServer
): MixCollectionRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<MixCollectionRuntime>

  if (!runtime.sessions || typeof runtime.sessions.get !== 'function') {
    return null
  }

  return runtime as MixCollectionRuntime
}

function getPathParams(parsedUrl: URL): MixCollectionPathParams | null {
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

function getCreateMixPayload(
  body: ApiRequest['body']
): CreateMixPayload | null {
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as CreateMixPayload
      return getCreateMixPayload(parsed)
    } catch {
      return null
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const payload = body as Partial<CreateMixPayload>
  if (
    !payload.track ||
    typeof payload.track !== 'object' ||
    Array.isArray(payload.track)
  ) {
    return null
  }

  if (payload.volume !== undefined) {
    if (
      typeof payload.volume !== 'number' ||
      !Number.isFinite(payload.volume) ||
      payload.volume < 0 ||
      payload.volume > 1
    ) {
      return null
    }
  }

  const track = payload.track as MixCreateTrackInput
  if (
    track.encoded !== undefined &&
    track.encoded !== null &&
    typeof track.encoded !== 'string'
  ) {
    return null
  }

  return {
    track,
    volume: payload.volume
  }
}

function normalizeMixTrackInfo(
  decodedTrack: EncodedTrackPayload
): TrackInfoExtended {
  return {
    ...decodedTrack.info,
    uri: decodedTrack.info.uri ?? '',
    artworkUrl: decodedTrack.info.artworkUrl ?? null,
    isrc: decodedTrack.info.isrc ?? null
  }
}

function buildMixTrackPayload(payload: CreateMixPayload): PlayerTrack {
  const encoded = payload.track.encoded?.trim()
  if (!encoded) {
    throw new Error('Track must provide track.encoded for mix creation.')
  }

  const decodedTrack = decodeTrack(encoded.replace(/ /g, '+'))

  return {
    encoded: decodedTrack.encoded,
    info: normalizeMixTrackInfo(decodedTrack),
    userData: decodedTrack.userData,
    pluginInfo: decodedTrack.pluginInfo
  }
}

async function handleCreateMix(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: MixCollectionPathParams,
  runtime: MixCollectionRuntime,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const payload = getCreateMixPayload(req.body)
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

  const mixConfig = runtime.options.playback.mix ?? {
    enabled: true,
    defaultVolume: 0.8,
    maxLayersMix: 5,
    autoCleanup: true
  }

  if (!mixConfig.enabled) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Mix feature is disabled',
      parsedUrl.pathname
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

    const trackPayload = buildMixTrackPayload(payload)
    const result = await session.players.addMix(
      pathParams.guildId,
      trackPayload,
      payload.volume ?? null
    )

    logger(
      'debug',
      'MixAPI',
      `Created mix ${result.id} for guild ${pathParams.guildId}`
    )

    const response: CreateMixResponse = {
      id: result.id,
      track: result.track,
      volume: result.volume
    }
    sendResponse(req, res, response, 201)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Error creating mix'
    logger('error', 'MixAPI', `Error creating mix: ${errorMessage}`)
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

async function handleGetMixes(
  req: ApiRequest,
  res: ApiResponse,
  pathParams: MixCollectionPathParams,
  runtime: MixCollectionRuntime,
  sendResponse: ApiSendResponse,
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

    const mixes = await session.players.getMixes(pathParams.guildId)
    const response: GetMixesResponse = { mixes }
    sendResponse(req, res, response, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Error getting mixes'
    logger('error', 'MixAPI', `Error getting mixes: ${errorMessage}`)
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
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getMixCollectionRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Mix collection runtime contract is incomplete.',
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

  if (req.method === 'POST') {
    await handleCreateMix(
      req,
      res,
      pathParams,
      runtime,
      sendResponse,
      parsedUrl
    )
    return
  }

  if (req.method === 'GET') {
    await handleGetMixes(req, res, pathParams, runtime, sendResponse, parsedUrl)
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

const mixCollectionRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'POST']
}

export default mixCollectionRoute
