import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { TrackEncodeInput } from '../typings/utils.types.ts'
import { encodeTrack, logger, sendErrorResponse } from '../utils.ts'

const INVALID_TRACK_LIST_MESSAGE =
  'tracks parameter must be an array and cannot be empty.'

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

function getTrackFromListItem(
  item: ApiRequest['body']
): TrackEncodeInput | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return null
  }

  const payload = item as Partial<TrackEncodeInput> & {
    info?: Partial<TrackEncodeInput>
  }
  const candidate =
    payload.info &&
    typeof payload.info === 'object' &&
    !Array.isArray(payload.info)
      ? payload.info
      : payload

  return isTrackEncodeInput(candidate) ? candidate : null
}

function getTrackList(body: ApiRequest['body']): TrackEncodeInput[] | null {
  if (!Array.isArray(body) || body.length === 0) {
    return null
  }

  const tracks: TrackEncodeInput[] = []
  for (const item of body) {
    const track = getTrackFromListItem(item)
    if (!track) {
      return null
    }
    tracks.push(track)
  }

  return tracks
}

function encodeTrackBatch(tracks: TrackEncodeInput[]): string[] {
  const encodedTracks: string[] = []

  logger('debug', 'Tracks', `Encoding ${tracks.length} tracks.`)
  for (const track of tracks) {
    encodedTracks.push(encodeTrack(track))
  }

  return encodedTracks
}

function handler(
  _nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): void {
  const tracks = getTrackList(req.body)

  if (!tracks) {
    sendErrorResponse(
      req,
      res,
      400,
      'Invalid request',
      INVALID_TRACK_LIST_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    sendResponse(req, res, encodeTrackBatch(tracks), 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to encode track'
    logger(
      'error',
      'Tracks',
      `Failed to encode one or more tracks from a batch of ${tracks.length}.`,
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

const encodedTracksRoute: ApiRouteModule = {
  handler,
  methods: ['POST']
}

export default encodedTracksRoute
