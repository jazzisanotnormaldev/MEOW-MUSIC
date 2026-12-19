import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

type MeaningResponseValue =
  | string
  | number
  | boolean
  | null
  | MeaningResponseValue[]
  | { [key: string]: MeaningResponseValue }

interface MeaningErrorData {
  message?: string

  severity?: string

  [key: string]: MeaningResponseValue | undefined
}

type MeaningRouteResult =
  | {
      loadType: 'meaning'
      data: MeaningResponseValue
    }
  | {
      loadType: 'empty'
      data: Record<string, never>
    }
  | {
      loadType: 'error'
      data: MeaningErrorData
    }

interface MeaningSourceWorkerManager {
  delegate: (
    req: ApiRequest,
    res: ApiResponse,
    task: 'loadMeaning',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      language: string
    }
  ) => boolean
}

type MeaningWorkerReference = object

interface MeaningWorkerManager {
  getBestWorker: () => MeaningWorkerReference

  execute: (
    worker: MeaningWorkerReference,
    task: 'loadMeaning',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      language: string
    }
  ) => Promise<MeaningRouteResult>
}

interface MeaningsManagerRuntime {
  loadMeaning: (
    track: Pick<EncodedTrackPayload, 'info'>,
    language: string
  ) => Promise<MeaningRouteResult>
}

interface MeaningRouteRuntime extends ApiNodelinkServer {
  sourceWorkerManager: MeaningSourceWorkerManager | null

  workerManager: MeaningWorkerManager | null

  meanings: MeaningsManagerRuntime | null
}

const MISSING_ENCODED_TRACK_MESSAGE = 'encodedTrack parameter is required.'

function getEncodedTrackFromQuery(parsedUrl: URL): string | null {
  const encodedTrack = parsedUrl.searchParams.get('encodedTrack')?.trim()
  if (!encodedTrack) {
    return null
  }

  return encodedTrack.replace(/ /g, '+')
}

function getLanguageFromQuery(parsedUrl: URL): string {
  const language = parsedUrl.searchParams.get('lang')?.trim()
  return language ? language : 'en'
}

function getMeaningRuntime(
  nodelink: ApiNodelinkServer
): MeaningRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<MeaningRouteRuntime>

  if (
    runtime.sourceWorkerManager === undefined ||
    runtime.workerManager === undefined ||
    runtime.meanings === undefined
  ) {
    return null
  }

  return runtime as MeaningRouteRuntime
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getMeaningRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Meaning runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const encodedTrack = getEncodedTrackFromQuery(parsedUrl)
  if (!encodedTrack) {
    logger('warn', 'Meaning', MISSING_ENCODED_TRACK_MESSAGE)
    sendErrorResponse(
      req,
      res,
      400,
      'missing encodedTrack parameter',
      MISSING_ENCODED_TRACK_MESSAGE,
      parsedUrl.pathname,
      true
    )
    return
  }

  const targetLanguage = getLanguageFromQuery(parsedUrl)

  let decodedTrack: EncodedTrackPayload
  try {
    decodedTrack = decodeTrack(encodedTrack)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Invalid encoded track'
    logger('warn', 'Meaning', `Invalid encoded track: ${errorMessage}`)
    sendErrorResponse(
      req,
      res,
      400,
      'invalid encodedTrack',
      errorMessage,
      parsedUrl.pathname,
      true
    )
    return
  }

  try {
    if (runtime.sourceWorkerManager) {
      const delegated = runtime.sourceWorkerManager.delegate(
        req,
        res,
        'loadMeaning',
        {
          decodedTrackInfo: decodedTrack.info,
          language: targetLanguage
        }
      )
      if (delegated) {
        return
      }
    }

    let meaning: MeaningRouteResult
    if (runtime.workerManager) {
      const worker = runtime.workerManager.getBestWorker()
      meaning = await runtime.workerManager.execute(worker, 'loadMeaning', {
        decodedTrackInfo: decodedTrack.info,
        language: targetLanguage
      })
    } else if (runtime.meanings?.loadMeaning) {
      meaning = await runtime.meanings.loadMeaning(decodedTrack, targetLanguage)
    } else {
      logger('error', 'Meaning', 'Meaning sources are not available.')
      sendErrorResponse(
        req,
        res,
        503,
        'meaning sources unavailable',
        'Meaning sources are not available.',
        parsedUrl.pathname,
        true
      )
      return
    }

    if (meaning.loadType === 'error') {
      sendErrorResponse(
        req,
        res,
        500,
        'failed to load meaning',
        meaning.data.message ?? 'Failed to load meaning',
        parsedUrl.pathname,
        true
      )
      return
    }

    sendResponse(req, res, meaning, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to load meaning'
    logger('error', 'Meaning', `Failed to load meaning: ${errorMessage}`)
    sendErrorResponse(
      req,
      res,
      500,
      'failed to load meaning',
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }
}

const meaningRoute: ApiRouteModule = {
  handler
}

export default meaningRoute
