import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { TrackEncodeInput } from '../typings/utils.types.ts'
import { encodeTrack, logger, sendErrorResponse } from '../utils.ts'

const MISSING_TRACK_MESSAGE = 'Track payload is required.'

const INVALID_TRACK_MESSAGE = 'Track payload must be a valid track info object.'

function isFiniteNumber(
  value: number | string | boolean | null | undefined
): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNullableString(
  value: string | number | boolean | null | undefined
): value is string | null {
  return value === null || typeof value === 'string'
}

function isTrackDetailsList(
  value: Array<string | null> | string | number | boolean | null | undefined
): value is Array<string | null> {
  return (
    Array.isArray(value) &&
    value.every((detail) => detail === null || typeof detail === 'string')
  )
}

function isTrackEncodeInput(
  candidate: Partial<TrackEncodeInput>
): candidate is TrackEncodeInput {
  return (
    typeof candidate.title === 'string' &&
    typeof candidate.author === 'string' &&
    isFiniteNumber(candidate.length) &&
    typeof candidate.identifier === 'string' &&
    typeof candidate.isStream === 'boolean' &&
    isNullableString(candidate.uri) &&
    isNullableString(candidate.artworkUrl) &&
    isNullableString(candidate.isrc) &&
    typeof candidate.sourceName === 'string' &&
    isFiniteNumber(candidate.position) &&
    isTrackDetailsList(candidate.details)
  )
}

function getTrackCandidate(
  req: ApiRequest,
  parsedUrl: URL
): Partial<TrackEncodeInput> | null | false {
  const trackParam = parsedUrl.searchParams.get('track')?.trim()
  if (trackParam) {
    try {
      const parsed = JSON.parse(trackParam) as Partial<TrackEncodeInput>
      return parsed
    } catch {
      return false
    }
  }

  const body = req.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const payload = body as Partial<TrackEncodeInput> & {
    info?: Partial<TrackEncodeInput>
  }

  if (
    payload.info &&
    typeof payload.info === 'object' &&
    !Array.isArray(payload.info)
  ) {
    return payload.info
  }

  return payload
}

function handler(
  _nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  const trackCandidate = getTrackCandidate(req, parsedUrl)

  if (trackCandidate === null) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      MISSING_TRACK_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  if (trackCandidate === false || !isTrackEncodeInput(trackCandidate)) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      INVALID_TRACK_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    logger('debug', 'Tracks', `Encoding track: ${trackCandidate.identifier}`)
    sendResponse(req, res, encodeTrack(trackCandidate), 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to encode track'
    logger(
      'error',
      'Tracks',
      `Failed to encode track ${trackCandidate.identifier}:`,
      error
    )
    sendErrorResponse(
      req,
      res,
      500,
      'Failed to encode track',
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

const encodeTrackRoute: ApiRouteModule = {
  handler
}

export default encodeTrackRoute
