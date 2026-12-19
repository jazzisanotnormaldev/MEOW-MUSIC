import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type {
  ApiTrackLoaderContext,
  LoadTracksIdentifierGroups,
  LoadTracksTarget,
  LoadTracksWorkerRequest
} from '../typings/api/loadTracks.types.ts'
import { logger, sendErrorResponse } from '../utils.ts'
import { normalizePlaylistResult } from '../utils/playlistNormalizer.ts'
import { validator } from '../validators.ts'

const URL_PROTOCOL_RE = /^(?:https?|ftts):\/\//i

const IDENTIFIER_RE =
  /^(?:(?<source>(?![A-Za-z]:[\\/])[A-Za-z0-9]+):\s*(?<query>(?!\/\/).+)|(?<local>(?:\/|[A-Za-z]:\\|\\).+))$/is

const IDENTIFIER_REQUIRED_MESSAGE = 'identifier parameter is required.'

const loadTracksSchema = validator.compile({
  identifier: {
    type: 'string',
    empty: false,
    messages: {
      required: IDENTIFIER_REQUIRED_MESSAGE,
      string: IDENTIFIER_REQUIRED_MESSAGE,
      stringEmpty: IDENTIFIER_REQUIRED_MESSAGE
    }
  }
})

type LoadTracksRuntime = ApiNodelinkServer & ApiTrackLoaderContext

function normalizeDefaultSearchSource(
  value: string | string[] | undefined
): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function parseIdentifier(
  identifier: string,
  defaultSearchSource: string | string[] | undefined
): LoadTracksTarget {
  if (URL_PROTOCOL_RE.test(identifier)) {
    return { kind: 'url', url: identifier }
  }

  const match = IDENTIFIER_RE.exec(identifier)
  const groups = match?.groups as LoadTracksIdentifierGroups | undefined

  if (groups?.local) {
    return { kind: 'search', source: 'local', query: groups.local.trim() }
  }

  if (groups?.source && groups?.query) {
    const cleanQuery = groups.query.replace(/\r?\n+/g, ' ').trim()
    if (groups.source === 'search') {
      return { kind: 'unifiedSearch', query: cleanQuery }
    }
    if (groups.source.toLowerCase() === 'isrc') {
      return {
        kind: 'search',
        source: normalizeDefaultSearchSource(defaultSearchSource),
        query: cleanQuery
      }
    }
    return { kind: 'search', source: groups.source, query: cleanQuery }
  }

  return {
    kind: 'search',
    source: normalizeDefaultSearchSource(defaultSearchSource),
    query: identifier.replace(/\r?\n+/g, ' ').trim()
  }
}

function buildWorkerRequest(target: LoadTracksTarget): LoadTracksWorkerRequest {
  if (target.kind === 'url') {
    return { task: 'resolve', payload: { url: target.url } }
  }
  if (target.kind === 'unifiedSearch') {
    return { task: 'unifiedSearch', payload: { query: target.query } }
  }
  return {
    task: 'search',
    payload: { source: target.source, query: target.query }
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const identifierParam = parsedUrl.searchParams.get('identifier')
  const validation = loadTracksSchema({
    identifier: identifierParam ?? undefined
  })

  if (validation !== true) {
    const errorMessage =
      (Array.isArray(validation) ? validation[0]?.message : undefined) ||
      IDENTIFIER_REQUIRED_MESSAGE
    logger('warn', 'Tracks', errorMessage)
    return sendErrorResponse(
      req,
      res,
      400,
      'missing identifier parameter',
      errorMessage,
      parsedUrl.pathname,
      true
    )
  }

  const identifier = (identifierParam ?? '').trim()
  if (!identifier) {
    logger('warn', 'Tracks', IDENTIFIER_REQUIRED_MESSAGE)
    return sendErrorResponse(
      req,
      res,
      400,
      'missing identifier parameter',
      IDENTIFIER_REQUIRED_MESSAGE,
      parsedUrl.pathname,
      true
    )
  }

  logger('debug', 'Tracks', `Loading tracks with identifier: "${identifier}"`)

  const target = parseIdentifier(
    identifier,
    nodelink.options.search.defaultSource
  )
  const workerRequest = buildWorkerRequest(target)
  const runtime = nodelink as LoadTracksRuntime

  try {
    const sourceWorkerManager = runtime.sourceWorkerManager
    if (sourceWorkerManager) {
      const delegated = sourceWorkerManager.delegate(
        req,
        res,
        workerRequest.task,
        workerRequest.payload
      )
      if (delegated) return
    }

    let result: unknown
    const workerManager = runtime.workerManager
    const sources = runtime.sources

    if (workerManager && !sourceWorkerManager) {
      const worker = workerManager.getBestWorker()
      result = await workerManager.execute(worker, 'loadTracks', { identifier })
    } else if (sources) {
      if (target.kind === 'url') {
        result = await sources.resolve(target.url)
      } else if (target.kind === 'unifiedSearch') {
        result = await sources.unifiedSearch(target.query)
      } else {
        result = await sources.search(target.source, target.query)
      }
    }

    if (result && typeof result === 'object' && 'loadType' in result) {
      normalizePlaylistResult(result, {
        sourceName: target.kind === 'search' ? target.source : undefined,
        url: target.kind === 'url' ? target.url : undefined
      })
    }

    return sendResponse(req, res, result, 200)
  } catch (err: unknown) {
    const error = err as Error
    logger(
      'error',
      'Tracks',
      `Failed to load track with identifier "${identifier}":`,
      error
    )
    return sendErrorResponse(
      req,
      res,
      500,
      'failed to load track',
      error.message || 'Failed to load track',
      parsedUrl.pathname,
      true
    )
  }
}

export default {
  handler
}
