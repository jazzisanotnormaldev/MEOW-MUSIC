import type SourceWorkerManager from '../managers/sourceWorkerManager.ts'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

type TrackStreamResponseValue =
  | string
  | number
  | boolean
  | null
  | TrackStreamResponseValue[]
  | { [key: string]: TrackStreamResponseValue }

interface TrackUrlResponse {
  exception?: {
    message: string
  }

  [key: string]: TrackStreamResponseValue | { message: string } | undefined
}

type TrackStreamWorkerReference = object

interface TrackStreamWorkerManager {
  getBestWorker: () => TrackStreamWorkerReference

  execute: (
    worker: TrackStreamWorkerReference,
    task: 'getTrackUrl',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      itag: number | null
    }
  ) => Promise<TrackUrlResponse>
}

interface TrackStreamSourceManager {
  getTrackUrl: (
    trackInfo: EncodedTrackPayload['info'],
    itag: number | null
  ) => Promise<TrackUrlResponse>
}

interface TrackStreamRuntime extends ApiNodelinkServer {
  workerManager: TrackStreamWorkerManager | null
  sourceWorkerManager?: Pick<SourceWorkerManager, 'execute'> | null

  sources: TrackStreamSourceManager | null
}

const MISSING_ENCODED_TRACK_MESSAGE = 'Missing encodedTrack parameter.'

function getEncodedTrackFromQuery(parsedUrl: URL): string | null {
  const encodedTrack = parsedUrl.searchParams.get('encodedTrack')?.trim()
  if (!encodedTrack) {
    return null
  }

  return encodedTrack.replace(/ /g, '+')
}

function getItagFromQuery(parsedUrl: URL): number | null | false {
  const itagParam = parsedUrl.searchParams.get('itag')
  if (!itagParam) {
    return null
  }

  const itag = Number(itagParam)
  return Number.isFinite(itag) ? itag : false
}

function getTrackStreamRuntime(
  nodelink: ApiNodelinkServer
): TrackStreamRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<TrackStreamRuntime>

  if (runtime.workerManager === undefined || runtime.sources === undefined) {
    return null
  }

  return runtime as TrackStreamRuntime
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  if (!nodelink.options.api.enableTrackStreamEndpoint) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      'The requested route was not found.',
      parsedUrl.pathname
    )
    return
  }

  const runtime = getTrackStreamRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Track stream runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const encodedTrack = getEncodedTrackFromQuery(parsedUrl)
  if (!encodedTrack) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      MISSING_ENCODED_TRACK_MESSAGE,
      parsedUrl.pathname
    )
    return
  }

  const itag = getItagFromQuery(parsedUrl)
  if (itag === false) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'itag parameter must be a valid number.',
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    const decodedTrack = decodeTrack(encodedTrack)

    let urlResult: TrackUrlResponse
    if (runtime.workerManager) {
      const worker = runtime.workerManager.getBestWorker()
      urlResult = await runtime.workerManager.execute(worker, 'getTrackUrl', {
        decodedTrackInfo: decodedTrack.info,
        itag
      })
    } else if (runtime.sourceWorkerManager) {
      urlResult = await runtime.sourceWorkerManager.execute<TrackUrlResponse>(
        'getTrackUrl',
        { track: decodedTrack.info, itag }
      )
    } else if (runtime.sources) {
      urlResult = await runtime.sources.getTrackUrl(decodedTrack.info, itag)
    } else {
      throw new Error('No source manager is available for track resolution.')
    }

    if (urlResult.exception) {
      sendErrorResponse(
        req,
        res,
        500,
        'Internal Server Error',
        urlResult.exception.message,
        parsedUrl.pathname
      )
      return
    }

    sendResponse(req, res, urlResult, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to get track stream'
    logger(
      'error',
      'TrackStream',
      `Failed to get track stream for ${encodedTrack}:`,
      error
    )
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

const trackStreamRoute: ApiRouteModule = {
  handler
}

export default trackStreamRoute
