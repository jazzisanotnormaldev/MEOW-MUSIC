import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

const INVALID_ENCODED_TRACKS_MESSAGE =
  'encodedTracks parameter must be a non-empty array of strings.'

function isEncodedTrackList(body: ApiRequest['body']): body is string[] {
  return (
    Array.isArray(body) &&
    body.length > 0 &&
    body.every(
      (encodedTrack) =>
        typeof encodedTrack === 'string' && encodedTrack.trim().length > 0
    )
  )
}

function normalizeEncodedTracks(encodedTracks: string[]): string[] {
  return encodedTracks.map((encodedTrack) =>
    encodedTrack.trim().replace(/ /g, '+')
  )
}

function decodeTrackBatch(encodedTracks: string[]): EncodedTrackPayload[] {
  const decodedTracks: EncodedTrackPayload[] = []

  logger('debug', 'Tracks', `Decoding ${encodedTracks.length} tracks.`)
  for (const encodedTrack of encodedTracks) {
    decodedTracks.push(decodeTrack(encodedTrack))
  }

  return decodedTracks
}

function handler(
  _nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  if (!isEncodedTrackList(req.body)) {
    sendErrorResponse(
      req,
      res,
      400,
      'Invalid request',
      INVALID_ENCODED_TRACKS_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  const encodedTracks = normalizeEncodedTracks(req.body)

  try {
    sendResponse(req, res, decodeTrackBatch(encodedTracks), 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to decode track'
    logger(
      'error',
      'Tracks',
      `Failed to decode one or more tracks from a batch of ${encodedTracks.length}.`,
      error
    )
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

const decodeTracksRoute: ApiRouteModule = {
  handler,
  methods: ['POST']
}

export default decodeTracksRoute
