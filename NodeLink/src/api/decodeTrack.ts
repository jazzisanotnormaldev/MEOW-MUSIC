import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

const MISSING_ENCODED_TRACK_MESSAGE = 'Missing encodedTrack parameter.'

interface DecodedTrackResponse {
  encoded: EncodedTrackPayload['encoded']

  info: EncodedTrackPayload['info']

  pluginInfo: EncodedTrackPayload['pluginInfo'] & {
    details?: EncodedTrackPayload['details']
  }

  userData: EncodedTrackPayload['userData']

  messageFlags: EncodedTrackPayload['messageFlags']
}

function getEncodedTrackFromQuery(parsedUrl: URL): string | null {
  const encodedTrack = parsedUrl.searchParams.get('encodedTrack')?.trim()
  if (!encodedTrack) {
    return null
  }

  return encodedTrack.replace(/ /g, '+')
}

function buildDecodeTrackResponse(
  decodedTrack: EncodedTrackPayload
): DecodedTrackResponse {
  return {
    encoded: decodedTrack.encoded,
    info: decodedTrack.info,
    pluginInfo: {
      ...decodedTrack.pluginInfo,
      ...(decodedTrack.details.length > 0
        ? { details: decodedTrack.details }
        : {})
    },
    userData: decodedTrack.userData,
    messageFlags: decodedTrack.messageFlags
  }
}

function handler(
  _nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  const encodedTrack = getEncodedTrackFromQuery(parsedUrl)

  if (!encodedTrack) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      MISSING_ENCODED_TRACK_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    logger('debug', 'Tracks', `Decoding track: ${encodedTrack}`)
    const decodedTrack = decodeTrack(encodedTrack)
    sendResponse(req, res, buildDecodeTrackResponse(decodedTrack), 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to decode track'
    logger('error', 'Tracks', `Failed to decode track ${encodedTrack}:`, error)
    sendErrorResponse(
      req,
      res,
      500,
      'Failed to decode track',
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

const decodeTrackRoute: ApiRouteModule = {
  handler
}

export default decodeTrackRoute
