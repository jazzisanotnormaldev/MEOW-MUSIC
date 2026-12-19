import type { LyricsRequestType } from '../managers/lyricsManager.ts'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

type LyricsResponseValue =
  | string
  | number
  | boolean
  | null
  | LyricsResponseValue[]
  | { [key: string]: LyricsResponseValue }

interface LyricsSourceWorkerManager {
  delegate: (
    req: ApiRequest,
    res: ApiResponse,
    task: 'loadLyrics',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      language?: string
      source?: string
      type?: LyricsRequestType
    }
  ) => boolean
}

type LyricsWorkerReference = object

interface LyricsWorkerManager {
  getBestWorker: () => LyricsWorkerReference

  execute: (
    worker: LyricsWorkerReference,
    task: 'loadLyrics',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      language?: string
      source?: string
      type?: LyricsRequestType
    }
  ) => Promise<LyricsResponseValue>
}

interface LyricsManagerRuntime {
  loadLyrics: (
    track: Pick<EncodedTrackPayload, 'info'>,
    language?: string,
    skipTrackSource?: boolean,
    requestedSource?: string,
    type?: LyricsRequestType
  ) => Promise<LyricsResponseValue>
}

interface LoadLyricsRuntime extends ApiNodelinkServer {
  sourceWorkerManager: LyricsSourceWorkerManager | null

  workerManager: LyricsWorkerManager | null

  lyrics: LyricsManagerRuntime
}

const MISSING_ENCODED_TRACK_MESSAGE = 'Missing encodedTrack parameter.'

function getEncodedTrackFromQuery(parsedUrl: URL): string | null {
  const encodedTrack = parsedUrl.searchParams.get('encodedTrack')?.trim()
  if (!encodedTrack) {
    return null
  }

  return encodedTrack.replace(/ /g, '+')
}

function getSourceFromQuery(parsedUrl: URL): string | undefined {
  const source = parsedUrl.searchParams.get('source')?.trim()
  return source ? source : undefined
}

function getLanguageFromQuery(parsedUrl: URL): string | undefined {
  const language = parsedUrl.searchParams.get('lang')?.trim()
  return language ? language : undefined
}

function getTypeFromQuery(parsedUrl: URL): LyricsRequestType | undefined {
  const raw = parsedUrl.searchParams.get('type')?.trim().toLowerCase()
  if (raw === 'onlycaptions' || raw === 'captions') return 'onlyCaptions'
  if (raw === 'lyrics') return 'lyrics'
  return undefined
}

function getLoadLyricsRuntime(
  nodelink: ApiNodelinkServer
): LoadLyricsRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<LoadLyricsRuntime>

  if (
    runtime.sourceWorkerManager === undefined ||
    runtime.workerManager === undefined ||
    runtime.lyrics === undefined
  ) {
    return null
  }

  return runtime as LoadLyricsRuntime
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getLoadLyricsRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Lyrics runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const encodedTrack = getEncodedTrackFromQuery(parsedUrl)
  const language = getLanguageFromQuery(parsedUrl)
  const source = getSourceFromQuery(parsedUrl)
  const type = getTypeFromQuery(parsedUrl)

  if (!encodedTrack) {
    logger('warn', 'Lyrics', MISSING_ENCODED_TRACK_MESSAGE)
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

    logger(
      'debug',
      'Lyrics',
      `Request to load lyrics for: ${decodedTrack.info.title}${language ? ` (Lang: ${language})` : ''}${source ? ` (Source: ${source})` : ''}`
    )

    if (runtime.sourceWorkerManager) {
      const delegated = runtime.sourceWorkerManager.delegate(
        req,
        res,
        'loadLyrics',
        {
          decodedTrackInfo: decodedTrack.info,
          language,
          source,
          type
        }
      )
      if (delegated) {
        return
      }
    }

    let lyricsData: LyricsResponseValue
    if (runtime.workerManager) {
      const worker = runtime.workerManager.getBestWorker()
      lyricsData = await runtime.workerManager.execute(worker, 'loadLyrics', {
        decodedTrackInfo: decodedTrack.info,
        language,
        source,
        type
      })
    } else {
      lyricsData = await runtime.lyrics.loadLyrics(
        decodedTrack,
        language,
        undefined,
        source,
        type
      )
    }

    sendResponse(req, res, lyricsData, 200)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Failed to load lyrics.'
    logger('error', 'Lyrics', 'Failed to load lyrics:', error)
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

const loadLyricsRoute: ApiRouteModule = {
  handler
}

export default loadLyricsRoute
