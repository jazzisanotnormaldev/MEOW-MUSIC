import OAuth from '../sources/youtube/OAuth.ts'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import { logger, sendErrorResponse } from '../utils.ts'

interface JsonRecord {
  [key: string]:
    | JsonRecord
    | JsonRecord[]
    | string
    | number
    | boolean
    | null
    | undefined
}

interface YoutubeConfigPayload {
  refreshToken?: string

  visitorData?: string
}

interface YoutubeConfigBodyInput {
  refreshToken?: JsonRecord[string]

  visitorData?: JsonRecord[string]
}

interface YoutubeConfigResponse {
  refreshToken: string | null

  visitorData: string | null

  isConfigured: boolean

  isValid: boolean | null
}

interface OAuthRuntime {
  refreshToken: string | string[]

  accessToken: string | null

  tokenExpiry: number

  getAccessToken: () => Promise<string | null>
}

interface YoutubeSourceRuntime {
  oauth?: {
    refreshToken?: string | string[] | null
    accessToken?: string | null
    tokenExpiry?: number
  }

  ytContext?: {
    client?: {
      visitorData?: string | null
    }
  }
}

interface YoutubeConfigWorker {
  id: number

  isConnected: () => boolean
}

interface LiveYoutubeConfig {
  refreshToken: string | null

  visitorData: string | null
}

interface YoutubeWorkerManagerRuntime {
  liveYoutubeConfig: LiveYoutubeConfig

  workers: YoutubeConfigWorker[]

  setLiveYoutubeConfig: (config: Partial<LiveYoutubeConfig>) => void

  execute: (
    worker: YoutubeConfigWorker,
    action: 'updateYoutubeConfig',
    payload: YoutubeConfigPayload
  ) => Promise<object>
}

interface YoutubeConfigRuntime extends ApiNodelinkServer {
  workerManager?: YoutubeWorkerManagerRuntime | null

  sources?: {
    sources?: Map<string, YoutubeSourceRuntime>
  }
}

function isObjectRecord(value: ApiRequest['body']): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getRuntime(nodelink: ApiNodelinkServer): YoutubeConfigRuntime {
  return nodelink as YoutubeConfigRuntime
}

function getNonEmptyString(value: JsonRecord[string]): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }

  return value.length > 0 ? value : undefined
}

function getPatchPayload(
  body: ApiRequest['body']
): YoutubeConfigPayload | null {
  if (!isObjectRecord(body)) {
    return null
  }

  const payload = body as YoutubeConfigBodyInput

  const refreshToken =
    payload.refreshToken === undefined
      ? undefined
      : getNonEmptyString(payload.refreshToken)
  if (payload.refreshToken !== undefined && refreshToken === undefined) {
    return null
  }

  const visitorData =
    payload.visitorData === undefined
      ? undefined
      : getNonEmptyString(payload.visitorData)
  if (payload.visitorData !== undefined && visitorData === undefined) {
    return null
  }

  return {
    refreshToken,
    visitorData
  }
}

function getFirstRefreshToken(
  value: string | string[] | null | undefined
): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }

  if (Array.isArray(value)) {
    for (const token of value) {
      if (typeof token === 'string' && token.length > 0) {
        return token
      }
    }
  }

  return null
}

function maskString(value: string | null, visibleChars = 5): string | null {
  if (!value) {
    return null
  }

  if (value.length <= visibleChars) {
    return '***'
  }

  return `${value.substring(0, visibleChars)}...[hidden]`
}

function getLocalYoutubeSource(
  runtime: YoutubeConfigRuntime
): YoutubeSourceRuntime | null {
  return runtime.sources?.sources?.get('youtube') ?? null
}

async function collectCurrentConfig(
  runtime: YoutubeConfigRuntime,
  parsedUrl: URL
): Promise<YoutubeConfigResponse> {
  let currentRefreshToken: string | null = null
  let currentVisitorData: string | null = null

  if (runtime.workerManager) {
    currentRefreshToken = runtime.workerManager.liveYoutubeConfig.refreshToken
    currentVisitorData = runtime.workerManager.liveYoutubeConfig.visitorData

    if (!currentRefreshToken) {
      currentRefreshToken = getFirstRefreshToken(
        runtime.options.sources.youtube?.clients?.settings?.TV?.refreshToken
      )
    }
  } else {
    const youtube = getLocalYoutubeSource(runtime)
    if (youtube) {
      currentRefreshToken = getFirstRefreshToken(youtube.oauth?.refreshToken)
      currentVisitorData = youtube.ytContext?.client?.visitorData ?? null
    }
  }

  let isValid: boolean | null = null
  if (
    parsedUrl.searchParams.get('validate') === 'true' &&
    currentRefreshToken !== null
  ) {
    try {
      const validator = new OAuth(runtime) as unknown as OAuthRuntime
      validator.refreshToken = currentRefreshToken
      validator.accessToken = null
      validator.tokenExpiry = 0
      isValid = Boolean(await validator.getAccessToken())
    } catch {
      isValid = false
    }
  }

  return {
    refreshToken: maskString(currentRefreshToken, 7),
    visitorData: maskString(currentVisitorData, 10),
    isConfigured: currentRefreshToken !== null,
    isValid
  }
}

async function validateRefreshToken(
  runtime: YoutubeConfigRuntime,
  refreshToken: string
): Promise<void> {
  logger('info', 'API', 'Sandboxing new YouTube refresh token for validation.')

  const sandboxOAuth = new OAuth(runtime) as unknown as OAuthRuntime
  sandboxOAuth.refreshToken = refreshToken
  sandboxOAuth.accessToken = null
  sandboxOAuth.tokenExpiry = 0

  const accessToken = await sandboxOAuth.getAccessToken()
  if (!accessToken) {
    throw new Error(
      'Google rejected the refresh token (Invalid Grant or similar).'
    )
  }

  logger('info', 'API', 'YouTube refresh token validated successfully.')
}

async function updateClusterConfig(
  runtime: YoutubeConfigRuntime,
  payload: YoutubeConfigPayload
): Promise<number> {
  const manager = runtime.workerManager
  if (!manager) {
    return 0
  }

  manager.setLiveYoutubeConfig({
    refreshToken: payload.refreshToken ?? undefined,
    visitorData: payload.visitorData ?? undefined
  })
  logger('info', 'API', 'Master LiveConfig updated for future workers.')
  logger('info', 'API', 'Propagating YouTube config to cluster workers.')

  const results = await Promise.all(
    manager.workers
      .filter((worker) => worker.isConnected())
      .map(async (worker) => {
        try {
          await manager.execute(worker, 'updateYoutubeConfig', payload)
          return 1
        } catch (error) {
          logger(
            'error',
            'API',
            `Failed to update worker ${worker.id}: ${error instanceof Error ? error.message : String(error)}`
          )
          return 0
        }
      })
  )

  return results.reduce<number>((total, value) => total + value, 0)
}

function updateLocalConfig(
  runtime: YoutubeConfigRuntime,
  payload: YoutubeConfigPayload
): number {
  logger('info', 'API', 'Updating local YouTube source.')

  const youtube = getLocalYoutubeSource(runtime)
  if (!youtube) {
    return 0
  }

  if (payload.refreshToken !== undefined && youtube.oauth) {
    youtube.oauth.refreshToken = payload.refreshToken
    youtube.oauth.accessToken = null
    youtube.oauth.tokenExpiry = 0
    logger('info', 'YouTube', 'Local refresh token updated.')
  }

  if (payload.visitorData !== undefined && youtube.ytContext?.client) {
    youtube.ytContext.client.visitorData = payload.visitorData
    logger('info', 'YouTube', 'Local visitor data updated.')
  }

  return 1
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getRuntime(nodelink)

  if (req.method === 'GET') {
    sendResponse(req, res, await collectCurrentConfig(runtime, parsedUrl), 200)
    return
  }

  if (req.method !== 'PATCH') {
    return
  }

  const payload = getPatchPayload(req.body)
  if (payload === null) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Invalid parameters',
      parsedUrl.pathname
    )
    return
  }

  if (payload.refreshToken === undefined && payload.visitorData === undefined) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'At least one field (refreshToken or visitorData) must be provided.',
      parsedUrl.pathname
    )
    return
  }

  if (payload.refreshToken !== undefined) {
    try {
      await validateRefreshToken(runtime, payload.refreshToken)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Token validation failed.'
      logger('warn', 'API', `YouTube token validation failed: ${message}`)
      sendErrorResponse(
        req,
        res,
        403,
        'Forbidden',
        `Token validation failed: ${message}. No changes were applied.`,
        parsedUrl.pathname
      )
      return
    }
  }

  try {
    const workersUpdated = runtime.workerManager
      ? await updateClusterConfig(runtime, payload)
      : updateLocalConfig(runtime, payload)

    const fieldsUpdated = [
      payload.refreshToken !== undefined ? 'refreshToken' : null,
      payload.visitorData !== undefined ? 'visitorData' : null
    ].filter((field): field is 'refreshToken' | 'visitorData' => field !== null)

    sendResponse(
      req,
      res,
      {
        message: 'YouTube configuration updated successfully.',
        workersUpdated,
        fieldsUpdated
      },
      200
    )
  } catch (error) {
    logger(
      'error',
      'API',
      `Critical error during config propagation: ${error instanceof Error ? error.message : String(error)}`
    )
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Failed to propagate configuration changes.',
      parsedUrl.pathname
    )
  }
}

const youtubeConfigRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'PATCH']
}

export default youtubeConfigRoute
