import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

type ChapterResponseValue =
  | string
  | number
  | boolean
  | null
  | ChapterResponseValue[]
  | { [key: string]: ChapterResponseValue }

interface ChaptersSourceWorkerManager {
  delegate: (
    req: ApiRequest,
    res: ApiResponse,
    task: 'loadChapters',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
    }
  ) => boolean
}

type ChaptersWorkerReference = object

interface ChaptersWorkerManager {
  getBestWorker: () => ChaptersWorkerReference

  execute: (
    worker: ChaptersWorkerReference,
    task: 'loadChapters',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
    }
  ) => Promise<ChapterResponseValue>
}

interface ChaptersSourceManager {
  getChapters: (
    track: Pick<EncodedTrackPayload, 'info'>
  ) => Promise<ChapterResponseValue>
}

interface LoadChaptersRuntime extends ApiNodelinkServer {
  sourceWorkerManager: ChaptersSourceWorkerManager | null

  workerManager: ChaptersWorkerManager | null

  sources: ChaptersSourceManager
}

const MISSING_ENCODED_TRACK_MESSAGE = 'Missing encodedTrack parameter.'

function getEncodedTrackFromQuery(parsedUrl: URL): string | null {
  const encodedTrack = parsedUrl.searchParams.get('encodedTrack')?.trim()
  if (!encodedTrack) {
    return null
  }

  return encodedTrack.replace(/ /g, '+')
}

function getLoadChaptersRuntime(
  nodelink: ApiNodelinkServer
): LoadChaptersRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<LoadChaptersRuntime>

  if (
    runtime.sourceWorkerManager === undefined ||
    runtime.workerManager === undefined ||
    runtime.sources === undefined
  ) {
    return null
  }

  return runtime as LoadChaptersRuntime
}

function supportsChapters(decodedTrack: EncodedTrackPayload): boolean {
  return (
    decodedTrack.info.sourceName === 'youtube' ||
    decodedTrack.info.sourceName === 'ytmusic'
  )
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getLoadChaptersRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Chapters runtime contract is incomplete.',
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

  try {
    const decodedTrack = decodeTrack(encodedTrack)
    if (!decodedTrack.info) {
      sendErrorResponse(
        req,
        res,
        400,
        'Bad Request',
        'The provided track is invalid.',
        parsedUrl.pathname
      )
      return
    }

    if (!supportsChapters(decodedTrack)) {
      sendResponse(req, res, [], 200)
      return
    }

    logger(
      'debug',
      'Chapters',
      `Request to load chapters for: ${decodedTrack.info.title}`
    )

    if (runtime.sourceWorkerManager) {
      const delegated = runtime.sourceWorkerManager.delegate(
        req,
        res,
        'loadChapters',
        {
          decodedTrackInfo: decodedTrack.info
        }
      )
      if (delegated) {
        return
      }
    }

    let chaptersData: ChapterResponseValue
    if (runtime.workerManager) {
      const worker = runtime.workerManager.getBestWorker()
      chaptersData = await runtime.workerManager.execute(
        worker,
        'loadChapters',
        {
          decodedTrackInfo: decodedTrack.info
        }
      )
    } else {
      chaptersData = await runtime.sources.getChapters(decodedTrack)
    }

    sendResponse(req, res, chaptersData, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to load chapters.'
    logger('error', 'Chapters', 'Failed to load chapters:', error)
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

const loadChaptersRoute: ApiRouteModule = {
  handler
}

export default loadChaptersRoute
