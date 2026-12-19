import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import { logger, makeRequest, sendErrorResponse } from '../utils.ts'

const CLIENT_ID =
  '861556708454-d6dlm3lh05idd8npek18k6be8ba3oc68.apps.googleusercontent.com'

const CLIENT_SECRET = 'SboVhoG9s0rNafixCSGGKXAT'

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

interface YoutubeOAuthErrorBody extends JsonRecord {
  error?: string

  error_description?: string
}

interface YoutubeOAuthBodyInput {
  refreshToken?: string
}

function isObjectRecord(value: ApiRequest['body']): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getRefreshToken(req: ApiRequest, parsedUrl: URL): string | null {
  if (req.method === 'GET') {
    const refreshToken = parsedUrl.searchParams.get('refreshToken')
    return typeof refreshToken === 'string' && refreshToken.length > 0
      ? refreshToken
      : null
  }

  if (req.method === 'POST' && isObjectRecord(req.body)) {
    const refreshToken = (req.body as YoutubeOAuthBodyInput).refreshToken
    return typeof refreshToken === 'string' && refreshToken.length > 0
      ? refreshToken
      : null
  }

  return null
}

function getOAuthErrorMessage(
  body: ApiRequest['body'],
  requestError: string | undefined
): string {
  if (typeof requestError === 'string' && requestError.length > 0) {
    return requestError
  }

  if (isObjectRecord(body)) {
    const oauthBody = body as YoutubeOAuthErrorBody
    if (
      typeof oauthBody.error_description === 'string' &&
      oauthBody.error_description.length > 0
    ) {
      return oauthBody.error_description
    }

    if (typeof oauthBody.error === 'string' && oauthBody.error.length > 0) {
      return oauthBody.error
    }
  }

  return 'Failed to refresh token'
}

async function handler(
  _nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const refreshToken = getRefreshToken(req, parsedUrl)
  if (refreshToken === null) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Missing refreshToken parameter.',
      parsedUrl.pathname
    )
    return
  }

  try {
    const result = await makeRequest('https://www.youtube.com/o/oauth2/token', {
      method: 'POST',
      body: {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      }
    })

    const body = result.body
    if (
      typeof result.statusCode !== 'number' ||
      result.statusCode !== 200 ||
      result.error
    ) {
      sendErrorResponse(
        req,
        res,
        500,
        'Internal Server Error',
        getOAuthErrorMessage(body, result.error),
        parsedUrl.pathname
      )
      return
    }

    if (isObjectRecord(body)) {
      const oauthBody = body as YoutubeOAuthErrorBody
      if (
        typeof oauthBody.error === 'string' ||
        typeof oauthBody.error_description === 'string'
      ) {
        sendErrorResponse(
          req,
          res,
          500,
          'Internal Server Error',
          getOAuthErrorMessage(oauthBody, undefined),
          parsedUrl.pathname
        )
        return
      }
    }

    sendResponse(
      req,
      res,
      isObjectRecord(body) ? body : { access_token: body },
      200
    )
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'OAuth refresh failed.'
    logger('error', 'API', `OAuth refresh failed: ${message}`)
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      message,
      parsedUrl.pathname
    )
  }
}

const youtubeOAuthRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'POST']
}

export default youtubeOAuthRoute
