import { createPcmResponse } from '../playback/pcmRange.ts'
import type { LoadStreamPayload } from '../typings/workers/worker.types.ts'
import { Buffer } from 'node:buffer'
import { Readable, pipeline, type Writable } from 'node:stream'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type {
  AudioResource,
  FiltersState,
  LyricsManagerLike
} from '../typings/playback/player.types.ts'
import type {
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult
} from '../typings/sources/source.types.ts'
import type {
  EncodedTrackPayload,
  HttpProxyConfig
} from '../typings/utils.types.ts'
import {
  decodeTrack,
  logger,
  makeRequest,
  sendErrorResponse
} from '../utils.ts'

let streamProcessorModulePromise: Promise<StreamProcessorModule> | null = null

const PCM_SAMPLE_RATE = 48000
const PCM_CHANNELS = 2
const PCM_BITS_PER_SAMPLE = 16
const PCM_BLOCK_ALIGN = PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8)
const PCM_BYTES_PER_SECOND =
  PCM_SAMPLE_RATE * PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8)
const PCM_BYTES_PER_MS = PCM_BYTES_PER_SECOND / 1000
const WAV_HEADER_SIZE = 44

const LOAD_STREAM_HEADERS = {
  'Content-Type': 'audio/l16;rate=48000;channels=2',
  'Accept-Ranges': 'bytes'
} as const

function createWavHeader(totalAudioBytes: number | null): Buffer {
  const buffer = Buffer.alloc(WAV_HEADER_SIZE)
  const byteRate = PCM_BYTES_PER_SECOND
  const dataSize = totalAudioBytes ?? 0x7ffffff0
  const maxRiffDataSize = 0xffffffff - 36

  if (
    !Number.isSafeInteger(dataSize) ||
    dataSize < 0 ||
    dataSize > maxRiffDataSize
  ) {
    throw new RangeError('WAV audio data exceeds the RIFF/WAVE size limit.')
  }

  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(dataSize + 36, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(PCM_CHANNELS, 22)
  buffer.writeUInt32LE(PCM_SAMPLE_RATE, 24)
  buffer.writeUInt32LE(byteRate, 28)
  buffer.writeUInt16LE(PCM_BLOCK_ALIGN, 32)
  buffer.writeUInt16LE(PCM_BITS_PER_SAMPLE, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)

  return buffer
}

type LoadStreamOutputFormat = 'raw' | 'wav' | 'passthrough' | 'formats'

interface LoadStreamInput {
  encodedTrack: string

  volume: number

  position: number

  filters: FiltersState

  format?: LoadStreamOutputFormat

  itag?: number
}

interface LoadStreamBodyPayload {
  encodedTrack?: string

  volume?: number

  position?: number

  filters?: FiltersState

  format?: string

  itag?: number

  listFormats?: boolean
}

interface StreamDelegateOptions {
  statusCode?: number

  headers?: Record<string, string>
}

interface LoadStreamSourceWorkerManager {
  hasAvailableWorkers: boolean
  execute: (
    task: 'getTrackUrl',
    payload: {
      track: EncodedTrackPayload['info']
      itag?: number
      includeStreamCapabilities?: boolean
    }
  ) => Promise<TrackUrlResult>
  openLoadStream: (
    payload: LoadStreamPayload,
    signal: AbortSignal
  ) => Promise<Readable | null>
  delegate: (
    req: ApiRequest,
    res: ApiResponse,
    task: 'loadStream',
    payload: LoadStreamPayload,
    options?: StreamDelegateOptions
  ) => boolean
}

type LoadStreamWorkerReference = object

interface LoadStreamWorkerManager {
  delegateStream: (
    req: ApiRequest,
    res: ApiResponse,
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      volume?: number
      position: number
      filters?: FiltersState
      itag?: number
      passthrough?: boolean
    },
    options?: StreamDelegateOptions
  ) => boolean

  getBestWorker: () => LoadStreamWorkerReference

  execute: (
    worker: LoadStreamWorkerReference,
    task: 'getTrackUrl',
    payload: {
      decodedTrackInfo: EncodedTrackPayload['info']
      itag?: number
    }
  ) => Promise<TrackUrlResult>
}

interface LoadStreamSourceManager {
  getTrackUrl: (
    trackInfo: EncodedTrackPayload['info'],
    itag?: number
  ) => Promise<TrackUrlResult>

  getTrackStream: (
    trackInfo: EncodedTrackPayload['info'] | TrackInfo,
    url: string,
    protocol?: string,
    additionalData?: TrackUrlResult['additionalData']
  ) => Promise<TrackStreamResult>

  getSource: (name: string) => object | null
}

type StreamingApiResponse = ApiResponse &
  Writable & {
    writableEnded: boolean
  }

type DestroyableReadable = Readable & {
  destroyed: boolean

  destroy: (error?: Error) => void
}

type StreamingAudioResource = AudioResource & {
  stream: DestroyableReadable
}

interface StreamProcessorRuntime {
  options: LoadStreamRuntime['options']

  logger: typeof logger

  statsManager: LoadStreamRuntime['statsManager']

  sources: LoadStreamSourceManager | null

  lyrics: LyricsManagerLike | null

  extensions?: {
    audioInterceptors?: Array<(stream: Readable) => void>
  }

  [key: string]: object | string | number | boolean | null | undefined
}

interface StreamProcessorModule {
  createAudioResource: (
    guildId: string,
    stream: Readable,
    type: string,
    nodelink: StreamProcessorRuntime,
    initialFilters?: FiltersState,
    volume?: number,
    audioMixer?: null,
    returnPCM?: boolean,
    enableAGC?: boolean
  ) => StreamingAudioResource

  createSeekeableAudioResource: (
    guildId: string,
    url: string,
    seekTime: number,
    endTime: number | undefined,
    nodelink: StreamProcessorRuntime,
    initialFilters: FiltersState,
    player: {
      streamInfo: TrackUrlResult
      loudnessNormalizer?: boolean
    },
    volume?: number,
    audioMixer?: null,
    returnPCM?: boolean
  ) => Promise<StreamingAudioResource | { exception: { message: string } }>
}

interface LoadStreamRuntime extends ApiNodelinkServer {
  options: ApiNodelinkServer['options'] & {
    enableLoadStreamEndpoint?: boolean
    audio?: {
      loudnessNormalizer?: boolean
    }
  }

  sourceWorkerManager: LoadStreamSourceWorkerManager | null

  workerManager: LoadStreamWorkerManager | null

  sources: LoadStreamSourceManager | null

  statsManager: ApiNodelinkServer['statsManager'] & {
    incrementPlaybackEvent: (event: string) => void
  }

  logger: typeof logger

  lyrics: LyricsManagerLike | null

  [key: string]: object | string | number | boolean | null | undefined
}

function getStreamProcessorModule(): Promise<StreamProcessorModule> {
  if (!streamProcessorModulePromise) {
    streamProcessorModulePromise = import(
      '../playback/processing/streamProcessor.ts'
    ) as unknown as Promise<StreamProcessorModule>
  }

  return streamProcessorModulePromise
}

function getLoadStreamRuntime(
  nodelink: ApiNodelinkServer
): LoadStreamRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<LoadStreamRuntime>

  if (
    runtime.sourceWorkerManager === undefined ||
    runtime.workerManager === undefined ||
    runtime.sources === undefined
  ) {
    return null
  }

  return runtime as LoadStreamRuntime
}

function normalizeLoadStreamInput(
  {
    encodedTrack,
    volume = 100,
    position = 0,
    filters = {},
    format: requestedFormat,
    itag,
    listFormats
  }: LoadStreamBodyPayload,
  defaultFormat: LoadStreamOutputFormat
): LoadStreamInput | null {
  const format = normalizeOutputFormat(
    listFormats ? 'formats' : requestedFormat,
    defaultFormat
  )
  if (
    typeof encodedTrack !== 'string' ||
    !encodedTrack.trim() ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    volume > 1000 ||
    !Number.isFinite(position) ||
    position < 0 ||
    !filters ||
    typeof filters !== 'object' ||
    Array.isArray(filters) ||
    (itag !== undefined && (!Number.isInteger(itag) || itag <= 0)) ||
    !format
  ) {
    return null
  }

  return { encodedTrack, volume, position, filters, format, itag }
}

function getFiltersFromQuery(parsedUrl: URL): FiltersState | undefined {
  const filtersRaw = parsedUrl.searchParams.get('filters')
  if (!filtersRaw) {
    return undefined
  }

  try {
    const parsed = JSON.parse(filtersRaw) as FiltersState
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

function normalizeOutputFormat(
  value: unknown,
  defaultFormat: LoadStreamOutputFormat
): LoadStreamOutputFormat | null {
  if (value === undefined || value === null || value === '') {
    return defaultFormat
  }

  if (typeof value !== 'string') {
    return null
  }

  const format = value.trim().toLowerCase()
  if (format === 'raw' || format === 'wav' || format === 'formats') {
    return format
  }
  if (
    format === 'passthrough' ||
    format === 'original' ||
    format === 'source'
  ) {
    return 'passthrough'
  }

  return null
}

type ParsedByteRange =
  | { kind: 'none' | 'ignore' }
  | { kind: 'unsatisfiable' }
  | { kind: 'range'; start: number; end: number }

function parseSingleByteRange(
  header: string | undefined,
  totalSize: number
): ParsedByteRange {
  if (!header) {
    return { kind: 'none' }
  }

  const value = header.trim()
  if (!/^bytes=/i.test(value) || value.includes(',')) {
    return { kind: 'ignore' }
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || (!match[1] && !match[2])) {
    return { kind: 'ignore' }
  }

  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    return { kind: 'unsatisfiable' }
  }

  const first = match[1]
  const last = match[2]

  if (!first) {
    const suffixLength = Number(last)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' }
    }

    return {
      kind: 'range',
      start: Math.max(totalSize - suffixLength, 0),
      end: totalSize - 1
    }
  }

  const start = Number(first)
  const requestedEnd = last ? Number(last) : totalSize - 1

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(requestedEnd) ||
    start < 0 ||
    requestedEnd < 0
  ) {
    return { kind: 'ignore' }
  }

  if (start >= totalSize || requestedEnd < start) {
    return { kind: 'unsatisfiable' }
  }

  return {
    kind: 'range',
    start,
    end: Math.min(requestedEnd, totalSize - 1)
  }
}

function getLoadStreamInput(
  req: ApiRequest,
  parsedUrl: URL,
  defaultFormat: LoadStreamOutputFormat
): LoadStreamInput | null {
  if (req.method === 'POST') {
    const { body } = req
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null
    return normalizeLoadStreamInput(body as LoadStreamBodyPayload, defaultFormat)
  }

  const query = parsedUrl.searchParams
  const volume = query.get('volume')
  const position = query.get('position') ?? query.get('t')
  const itag = query.get('itag')
  return normalizeLoadStreamInput(
    {
      encodedTrack: query.get('encodedTrack')?.trim(),
      volume: volume ? Number(volume) : undefined,
      position: position ? Number(position) : undefined,
      itag: itag ? Number(itag) : undefined,
      filters: getFiltersFromQuery(parsedUrl),
      format: query.get('format') ?? undefined,
      listFormats: query.get('formats') === 'true' || query.get('listFormats') === 'true'
    },
    defaultFormat
  )
}

async function getTrackUrlResult(
  nodelink: LoadStreamRuntime,
  decodedTrack: EncodedTrackPayload,
  itag?: number
): Promise<TrackUrlResult> {
  if (nodelink.sourceWorkerManager?.hasAvailableWorkers) {
    return nodelink.sourceWorkerManager.execute('getTrackUrl', {
      track: decodedTrack.info,
      itag,
      includeStreamCapabilities: true
    })
  }
  if (nodelink.workerManager) {
    const worker = nodelink.workerManager.getBestWorker()
    return await nodelink.workerManager.execute(worker, 'getTrackUrl', {
      decodedTrackInfo: decodedTrack.info,
      itag
    })
  }

  if (!nodelink.sources) {
    throw new Error('Sources manager is not available for loadStream.')
  }

  return await nodelink.sources.getTrackUrl(decodedTrack.info, itag)
}

const EXPOSED_STREAM_HEADERS =
  'Content-Range, Accept-Ranges, Content-Length, X-NodeLink-Passthrough, X-NodeLink-Source, X-NodeLink-Format, X-NodeLink-Protocol, X-NodeLink-Seekable'

interface RawSourceFormatEntry {
  itag?: number
  mimeType?: string
  qualityLabel?: string
  bitrate?: number
  audioQuality?: string
  contentLength?: string | number
  width?: number
  height?: number
  fps?: number
}

function resolvePassthroughContentType(
  formatStr: string | undefined,
  mimeType: string | undefined,
  upstreamContentType: string | undefined
): string {
  const cleanUpstream = upstreamContentType?.trim()
  if (
    cleanUpstream &&
    !cleanUpstream.toLowerCase().startsWith('application/octet-stream')
  ) {
    return cleanUpstream
  }

  const cleanMime = mimeType?.trim()
  if (cleanMime) {
    return cleanMime
  }

  const lower = (formatStr || '').toLowerCase()
  if (lower.includes('webm/opus')) return 'audio/webm; codecs="opus"'
  if (lower.includes('webm')) return 'audio/webm'
  if (lower.includes('flac')) return 'audio/flac'
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'audio/mpeg'
  if (lower.includes('m4a') || lower.includes('mp4') || lower.includes('fmp4'))
    return 'audio/mp4'
  if (lower.includes('aac')) return 'audio/aac'
  if (lower.includes('ogg') || lower.includes('opus')) return 'audio/ogg'
  if (lower.includes('wav')) return 'audio/wav'
  if (lower.includes('mpegts') || lower === 'ts') return 'video/mp2t'

  return 'application/octet-stream'
}

function parseMimeMetadata(mimeType: string | undefined): {
  type: 'audio' | 'video' | 'muxed'
  format: string | null
  codec: string | null
} {
  if (!mimeType) {
    return { type: 'audio', format: null, codec: null }
  }

  const [basePart = '', paramsPart = ''] = mimeType.split(';')
  const [mediaKind = '', subType = ''] = basePart
    .trim()
    .toLowerCase()
    .split('/')
  const codecMatch = /codecs="([^"]+)"/i.exec(paramsPart)
  const codec = codecMatch?.[1] ?? null

  let type: 'audio' | 'video' | 'muxed' = 'audio'
  if (mediaKind === 'video') {
    type = codec?.includes(',') ? 'muxed' : 'video'
  }

  const format = subType || null
  return { type, format, codec }
}

function parseOptionalPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseInt(value, 10)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed
    }
  }
  return null
}

function buildNormalizedFormatsPayload(
  decodedTrack: EncodedTrackPayload,
  urlResult: TrackUrlResult,
  isLiveStream: boolean
): Record<string, unknown> {
  const extendedResult = urlResult as TrackUrlResult & {
    itag?: number
    mimeType?: string
    formats?: RawSourceFormatEntry[]
  }
  const additionalData = (urlResult.additionalData ?? {}) as Record<
    string,
    unknown
  >
  const effectiveSource =
    urlResult.newTrack?.info?.sourceName ?? decodedTrack.info.sourceName
  const protocol = urlResult.protocol ?? 'http'
  const formatStr =
    typeof urlResult.format === 'string' ? urlResult.format : undefined
  const isDirectHttp =
    Boolean(urlResult.url) &&
    protocol !== 'hls' &&
    protocol !== 'sabr' &&
    effectiveSource !== 'local' &&
    effectiveSource !== 'deezer'

  const rawFormats = Array.isArray(extendedResult.formats)
    ? extendedResult.formats
    : Array.isArray(additionalData.formats)
      ? (additionalData.formats as RawSourceFormatEntry[])
      : null

  const defaultMime = resolvePassthroughContentType(
    formatStr,
    extendedResult.mimeType,
    undefined
  )

  const formats = rawFormats
    ? rawFormats
        .filter((entry) => entry && typeof entry.itag === 'number')
        .map((entry) => {
          const parsed = parseMimeMetadata(entry.mimeType)
          return {
            itag: entry.itag,
            type: parsed.type,
            format: parsed.format,
            codec: parsed.codec,
            mimeType: entry.mimeType ?? null,
            bitrate: typeof entry.bitrate === 'number' ? entry.bitrate : null,
            quality: entry.qualityLabel ?? entry.audioQuality ?? null,
            width: typeof entry.width === 'number' ? entry.width : null,
            height: typeof entry.height === 'number' ? entry.height : null,
            fps: typeof entry.fps === 'number' ? entry.fps : null,
            contentLength: parseOptionalPositiveInt(entry.contentLength)
          }
        })
    : [
        {
          itag: extendedResult.itag ?? null,
          type: 'audio',
          format: formatStr ?? null,
          codec: parseMimeMetadata(defaultMime).codec,
          mimeType: defaultMime,
          bitrate: null,
          quality: null,
          width: null,
          height: null,
          fps: null,
          contentLength:
            parseOptionalPositiveInt(additionalData.contentLength) ??
            parseOptionalPositiveInt(additionalData.FILESIZE)
        }
      ]

  return {
    source: effectiveSource,
    protocol,
    format: formatStr ?? null,
    mimeType: defaultMime,
    itag: extendedResult.itag ?? null,
    seekable: !isLiveStream,
    byteRangeSupported: !isLiveStream && isDirectHttp,
    formats
  }
}

function destroyStream(stream: DestroyableReadable | null): void {
  if (stream && !stream.destroyed) {
    stream.destroy()
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const streamResponse = res as StreamingApiResponse

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': EXPOSED_STREAM_HEADERS
    })
    res.end()
    return
  }

  const runtime = getLoadStreamRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Load stream runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  if (!runtime.options.api.enableLoadStreamEndpoint) {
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

  const defaultFormat = runtime.options.playback.disablePlayers
    ? 'passthrough'
    : 'raw'
  const input = getLoadStreamInput(req, parsedUrl, defaultFormat)
  if (!input) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Invalid parameters. `format` must be `raw`, `wav`, `passthrough` (`original`/`source`), or `formats`.',
      parsedUrl.pathname
    )
    return
  }

  const encodedTrack = input.encodedTrack.replace(/ /g, '+')
  let pcmStream: DestroyableReadable | null = null
  let fetchedStream: DestroyableReadable | null = null
  let clientClosed = false
  const requestLifetime = new AbortController()

  const cleanup = (): void => {
    destroyStream(pcmStream)
    destroyStream(fetchedStream)
  }

  const acceptFetchedStream = (
    fetched: TrackStreamResult
  ): DestroyableReadable | null => {
    if (clientClosed) {
      if (fetched.stream) destroyStream(fetched.stream as DestroyableReadable)
      return null
    }
    if (fetched.exception || !fetched.stream) {
      sendErrorResponse(
        req,
        res,
        500,
        'Internal Server Error',
        fetched.exception?.message || 'Failed to fetch stream',
        parsedUrl.pathname
      )
      return null
    }
    return fetched.stream as DestroyableReadable
  }

  const onResponseClose = (): void => {
    if (!streamResponse.writableEnded) {
      clientClosed = true
      requestLifetime.abort()
      cleanup()
    }
  }

  streamResponse.once('close', onResponseClose)

  try {
    const decodedTrack = decodeTrack(encodedTrack)
    const trackDurationMs = Number(decodedTrack.info.length)
    const isLiveStream =
      Boolean(decodedTrack.info.isStream) ||
      !Number.isFinite(trackDurationMs) ||
      trackDurationMs <= 0

    if (input.format === 'formats' || input.format === 'passthrough') {
      if (
        !runtime.sources &&
        !runtime.workerManager &&
        !runtime.sourceWorkerManager?.hasAvailableWorkers
      ) {
        sendErrorResponse(
          req,
          res,
          503,
          'Service Unavailable',
          'Sources manager is not available for loadStream.',
          parsedUrl.pathname
        )
        return
      }

      const urlResult = await getTrackUrlResult(
        runtime,
        decodedTrack,
        input.itag
      )
      if (clientClosed) {
        return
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

      if (input.format === 'formats') {
        const payload = buildNormalizedFormatsPayload(
          decodedTrack,
          urlResult,
          isLiveStream
        )
        const jsonBody = JSON.stringify(payload)
        streamResponse.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(jsonBody)),
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': EXPOSED_STREAM_HEADERS
        })
        streamResponse.end(req.method === 'HEAD' ? undefined : jsonBody)
        return
      }

      const extendedResult = urlResult as TrackUrlResult & {
        itag?: number
        mimeType?: string
        formats?: RawSourceFormatEntry[]
      }
      const additionalData = (urlResult.additionalData ?? {}) as Record<
        string,
        unknown
      >
      const effectiveSource =
        urlResult.newTrack?.info?.sourceName ?? decodedTrack.info.sourceName
      const protocol = urlResult.protocol ?? 'http'
      const formatStr =
        typeof urlResult.format === 'string' ? urlResult.format : 'unknown'
      const matchedFormatEntry =
        extendedResult.itag !== undefined
          ? (
              extendedResult.formats ??
              (Array.isArray(additionalData.formats)
                ? (additionalData.formats as RawSourceFormatEntry[])
                : [])
            ).find((entry) => entry.itag === extendedResult.itag)
          : undefined
      const resolvedMimeType =
        extendedResult.mimeType ?? matchedFormatEntry?.mimeType
      const isHls = protocol === 'hls'
      const isSabr = protocol === 'sabr'
      const isLocal = effectiveSource === 'local'
      const isDeezer = effectiveSource === 'deezer'
      const seekPositionMs = isLiveStream ? 0 : input.position

      const passthroughMetaHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': EXPOSED_STREAM_HEADERS,
        'X-NodeLink-Passthrough': 'true',
        'X-NodeLink-Source': effectiveSource,
        'X-NodeLink-Format': formatStr,
        'X-NodeLink-Protocol': protocol,
        'X-NodeLink-Seekable': String(!isLiveStream)
      }

      if (urlResult.url && !isHls && !isSabr && !isLocal && !isDeezer) {
        const upstreamHeaders: Record<string, string> = {}
        const sourceHeaders = additionalData.headers
        if (
          sourceHeaders &&
          typeof sourceHeaders === 'object' &&
          !Array.isArray(sourceHeaders)
        ) {
          for (const [key, value] of Object.entries(
            sourceHeaders as Record<string, unknown>
          )) {
            if (typeof value === 'string') {
              upstreamHeaders[key] = value
            }
          }
        }

        const clientRange =
          typeof req.headers.range === 'string' ? req.headers.range.trim() : ''
        if (clientRange && !isLiveStream) {
          upstreamHeaders.Range = clientRange
        }

        const isHead = req.method === 'HEAD'
        const upstreamResponse = await makeRequest(urlResult.url, {
          method: isHead ? 'HEAD' : 'GET',
          streamOnly: !isHead,
          headers: upstreamHeaders,
          proxy: additionalData.proxy as HttpProxyConfig | undefined
        })

        if (clientClosed) {
          if (upstreamResponse.stream) {
            destroyStream(upstreamResponse.stream as DestroyableReadable)
          }
          return
        }

        const upstreamStatus = upstreamResponse.statusCode ?? 502
        const rawUpstreamHeaders = (upstreamResponse.headers ?? {}) as Record<
          string,
          string | string[] | undefined
        >
        const getHeader = (name: string): string | undefined => {
          const val = rawUpstreamHeaders[name]
          return Array.isArray(val) ? val[0] : val
        }

        if (upstreamStatus === 416) {
          if (upstreamResponse.stream) {
            destroyStream(upstreamResponse.stream as DestroyableReadable)
          }
          const contentRange = getHeader('content-range')
          streamResponse.writeHead(416, {
            ...(contentRange ? { 'Content-Range': contentRange } : {}),
            'Accept-Ranges': 'bytes',
            'Content-Type': 'text/plain',
            ...passthroughMetaHeaders
          })
          streamResponse.end('Requested range not satisfiable')
          return
        }

        if (
          upstreamResponse.error ||
          (upstreamStatus !== 200 && upstreamStatus !== 206) ||
          (!isHead && !upstreamResponse.stream)
        ) {
          if (upstreamResponse.stream) {
            destroyStream(upstreamResponse.stream as DestroyableReadable)
          }
          sendErrorResponse(
            req,
            res,
            502,
            'Bad Gateway',
            upstreamResponse.error ||
              `Upstream responded with status ${upstreamStatus}.`,
            parsedUrl.pathname
          )
          return
        }

        const contentType = resolvePassthroughContentType(
          formatStr,
          resolvedMimeType,
          getHeader('content-type')
        )
        const contentLength =
          getHeader('content-length') ??
          (upstreamStatus === 200
            ? (parseOptionalPositiveInt(
                additionalData.contentLength ??
                  matchedFormatEntry?.contentLength
              )?.toString() ?? undefined)
            : undefined)
        const contentRange = getHeader('content-range')
        const acceptRanges = isLiveStream
          ? 'none'
          : getHeader('accept-ranges') || 'bytes'

        const responseHeaders: Record<string, string> = {
          'Content-Type': contentType,
          'Accept-Ranges': acceptRanges,
          ...(contentLength ? { 'Content-Length': contentLength } : {}),
          ...(contentRange ? { 'Content-Range': contentRange } : {}),
          ...passthroughMetaHeaders
        }

        if (isHead) {
          streamResponse.writeHead(upstreamStatus, responseHeaders)
          streamResponse.end()
          return
        }

        fetchedStream = upstreamResponse.stream as DestroyableReadable
        streamResponse.writeHead(upstreamStatus, responseHeaders)

        pipeline(
          fetchedStream,
          streamResponse,
          (error: NodeJS.ErrnoException | null) => {
            if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
              logger(
                'error',
                'LoadStream',
                `Passthrough output failed for ${decodedTrack.info.title}: ${error.message}`
              )
            }
            cleanup()
          }
        )
        return
      }

      const fallbackContentLength =
        seekPositionMs === 0 && !isLiveStream
          ? (parseOptionalPositiveInt(
              additionalData.contentLength ?? additionalData.FILESIZE
            )?.toString() ?? undefined)
          : undefined
      const baseContentType = resolvePassthroughContentType(
        formatStr,
        resolvedMimeType,
        undefined
      )
      const sourcePassthroughHeaders: Record<string, string> = {
        'Content-Type': baseContentType,
        'Accept-Ranges': 'none',
        ...(fallbackContentLength
          ? { 'Content-Length': fallbackContentLength }
          : {}),
        ...passthroughMetaHeaders
      }

      if (req.method === 'HEAD') {
        streamResponse.writeHead(200, sourcePassthroughHeaders)
        streamResponse.end()
        return
      }

      if (runtime.sourceWorkerManager) {
        const payload = {
          decodedTrackInfo: {
            ...decodedTrack.info,
            uri: decodedTrack.info.uri ?? ''
          },
          position: seekPositionMs,
          passthrough: true,
          resolvedTrackUrl: urlResult
        }
        fetchedStream = await runtime.sourceWorkerManager.openLoadStream(
          payload,
          requestLifetime.signal
        )
        if (clientClosed) {
          cleanup()
          return
        }
        if (fetchedStream) {
          streamResponse.writeHead(200, sourcePassthroughHeaders)
          pipeline(fetchedStream, streamResponse, cleanup)
          return
        }
        if (
          runtime.sourceWorkerManager.delegate(
            req,
            res,
            'loadStream',
            payload,
            {
              statusCode: 200,
              headers: sourcePassthroughHeaders
            }
          )
        )
          return
      }

      if (!runtime.sources && runtime.workerManager) {
        const delegated = runtime.workerManager.delegateStream(
          req,
          res,
          {
            decodedTrackInfo: decodedTrack.info,
            position: seekPositionMs,
            itag: input.itag,
            passthrough: true
          },
          {
            statusCode: 200,
            headers: sourcePassthroughHeaders
          }
        )
        if (delegated) {
          return
        }

        sendErrorResponse(
          req,
          res,
          503,
          'Service Unavailable',
          'No available workers to stream audio.',
          parsedUrl.pathname
        )
        return
      }

      if (!runtime.sources || !urlResult.url) {
        throw new Error(
          'Unable to fetch source stream for the requested track.'
        )
      }

      const fetched = await runtime.sources.getTrackStream(
        urlResult.newTrack?.info ?? decodedTrack.info,
        urlResult.url,
        urlResult.protocol,
        {
          ...additionalData,
          startTime: seekPositionMs
        }
      )

      fetchedStream = acceptFetchedStream(fetched)
      if (!fetchedStream) return
      const finalHeaders: Record<string, string> = {
        ...sourcePassthroughHeaders,
        'Content-Type': resolvePassthroughContentType(
          fetched.type ?? formatStr,
          resolvedMimeType,
          undefined
        )
      }

      streamResponse.writeHead(200, finalHeaders)
      pipeline(
        fetchedStream,
        streamResponse,
        (error: NodeJS.ErrnoException | null) => {
          if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
            logger(
              'error',
              'LoadStream',
              `Passthrough stream failed for ${decodedTrack.info.title}: ${error.message}`
            )
          }
          cleanup()
        }
      )
      return
    }

    const isWav = input.format === 'wav'

    let totalTrackFrames = isLiveStream
      ? 0
      : Math.max(0, Math.floor(trackDurationMs * (PCM_SAMPLE_RATE / 1000)))
    let fullTrackPcmBytes = totalTrackFrames * PCM_BLOCK_ALIGN
    let fullTrackFileSize = isLiveStream
      ? 0
      : fullTrackPcmBytes + (isWav ? WAV_HEADER_SIZE : 0)

    if (
      !isLiveStream &&
      (!Number.isSafeInteger(fullTrackPcmBytes) ||
        fullTrackPcmBytes < 0 ||
        (isWav && fullTrackPcmBytes > 0xffffffff - 36))
    ) {
      sendErrorResponse(
        req,
        res,
        413,
        'Payload Too Large',
        'The generated audio representation exceeds the supported size.',
        parsedUrl.pathname
      )
      return
    }

    const rangeHeader =
      typeof req.headers.range === 'string' ? req.headers.range.trim() : ''
    const isFullOpenEndedRange =
      !isLiveStream && fullTrackFileSize > 0 && /^bytes=0-$/i.test(rangeHeader)

    let parsedRange = isLiveStream
      ? { kind: 'ignore' as const }
      : parseSingleByteRange(rangeHeader || undefined, fullTrackFileSize)

    if (parsedRange.kind === 'unsatisfiable') {
      streamResponse.writeHead(416, {
        'Content-Range': `bytes */${fullTrackFileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Type': 'text/plain',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers':
          'Content-Range, Accept-Ranges, Content-Length'
      })
      streamResponse.end('Requested range not satisfiable')
      return
    }

    let isRangeRequest = parsedRange.kind === 'range' && !isFullOpenEndedRange
    const requestedStartFrame = Math.max(
      0,
      Math.floor(input.position * (PCM_SAMPLE_RATE / 1000))
    )
    let baseFrame = isLiveStream
      ? requestedStartFrame
      : isRangeRequest || isFullOpenEndedRange
        ? 0
        : Math.min(requestedStartFrame, totalTrackFrames)
    let basePositionMs = isLiveStream
      ? input.position
      : baseFrame / (PCM_SAMPLE_RATE / 1000)
    let totalPcmBytes = isLiveStream
      ? 0
      : fullTrackPcmBytes - baseFrame * PCM_BLOCK_ALIGN
    let totalFileSize = isLiveStream
      ? 0
      : totalPcmBytes + (isWav ? WAV_HEADER_SIZE : 0)

    const activeRange =
      parsedRange.kind === 'range' && !isFullOpenEndedRange ? parsedRange : null
    let rangeStart = activeRange ? activeRange.start : 0
    let rangeEnd = activeRange
      ? activeRange.end
      : Math.max(totalFileSize - 1, 0)
    let rangeLength = isRangeRequest ? rangeEnd - rangeStart + 1 : totalFileSize

    let rangeHeaderBytesToSend: Buffer | null = null
    let pcmSkipBytes = 0
    let pcmBytesToSend = rangeLength
    let streamStartPositionMs = basePositionMs

    if (isRangeRequest) {
      let pcmByteOffset = rangeStart

      if (isWav) {
        const wavHeader = createWavHeader(fullTrackPcmBytes)
        if (rangeStart < WAV_HEADER_SIZE) {
          const headerEnd = Math.min(WAV_HEADER_SIZE, rangeEnd + 1)
          rangeHeaderBytesToSend = wavHeader.subarray(rangeStart, headerEnd)
          pcmBytesToSend -= rangeHeaderBytesToSend.length
          pcmByteOffset = 0
        } else {
          pcmByteOffset = rangeStart - WAV_HEADER_SIZE
        }
      }

      if (pcmBytesToSend > 0) {
        const seekPositionMs = Math.floor(pcmByteOffset / PCM_BYTES_PER_MS)
        const seekByteOffset = seekPositionMs * PCM_BYTES_PER_MS
        pcmSkipBytes = pcmByteOffset - seekByteOffset
        streamStartPositionMs = seekPositionMs
      }
    }

    const commonHeaders: Record<string, string> = {
      'Content-Type': isWav ? 'audio/wav' : LOAD_STREAM_HEADERS['Content-Type'],
      'Accept-Ranges': isLiveStream ? 'none' : 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers':
        'Content-Range, Accept-Ranges, Content-Length'
    }

    const buildEffectiveHeaders = (): Record<string, string> =>
      isRangeRequest
        ? {
            ...commonHeaders,
            'Content-Range': `bytes ${rangeStart}-${rangeEnd}/${totalFileSize}`,
            'Content-Length': String(rangeLength)
          }
        : {
            ...commonHeaders,
            ...(!isLiveStream && !isFullOpenEndedRange
              ? { 'Content-Length': String(totalFileSize) }
              : {})
          }
    let effectiveHeaders = buildEffectiveHeaders()

    const recalculateFiniteRepresentation = (durationMs: number): boolean => {
      if (!Number.isFinite(durationMs) || durationMs <= 0 || isLiveStream) {
        return true
      }

      totalTrackFrames = Math.max(
        0,
        Math.floor(durationMs * (PCM_SAMPLE_RATE / 1000))
      )
      fullTrackPcmBytes = totalTrackFrames * PCM_BLOCK_ALIGN
      fullTrackFileSize = fullTrackPcmBytes + (isWav ? WAV_HEADER_SIZE : 0)

      parsedRange = parseSingleByteRange(
        rangeHeader || undefined,
        fullTrackFileSize
      )
      if (parsedRange.kind === 'unsatisfiable') return false

      isRangeRequest = parsedRange.kind === 'range' && !isFullOpenEndedRange
      baseFrame =
        isRangeRequest || isFullOpenEndedRange
          ? 0
          : Math.min(requestedStartFrame, totalTrackFrames)
      basePositionMs = baseFrame / (PCM_SAMPLE_RATE / 1000)
      totalPcmBytes = fullTrackPcmBytes - baseFrame * PCM_BLOCK_ALIGN
      totalFileSize = totalPcmBytes + (isWav ? WAV_HEADER_SIZE : 0)

      const nextActiveRange =
        parsedRange.kind === 'range' && !isFullOpenEndedRange
          ? parsedRange
          : null
      rangeStart = nextActiveRange ? nextActiveRange.start : 0
      rangeEnd = nextActiveRange
        ? nextActiveRange.end
        : Math.max(totalFileSize - 1, 0)
      rangeLength = isRangeRequest ? rangeEnd - rangeStart + 1 : totalFileSize

      rangeHeaderBytesToSend = null
      pcmSkipBytes = 0
      pcmBytesToSend = rangeLength
      streamStartPositionMs = basePositionMs

      if (isRangeRequest) {
        let pcmByteOffset = rangeStart
        if (isWav) {
          const wavHeader = createWavHeader(fullTrackPcmBytes)
          if (rangeStart < WAV_HEADER_SIZE) {
            const headerEnd = Math.min(WAV_HEADER_SIZE, rangeEnd + 1)
            rangeHeaderBytesToSend = wavHeader.subarray(rangeStart, headerEnd)
            pcmBytesToSend -= rangeHeaderBytesToSend.length
            pcmByteOffset = 0
          } else {
            pcmByteOffset = rangeStart - WAV_HEADER_SIZE
          }
        }

        if (pcmBytesToSend > 0) {
          const seekPositionMs = Math.floor(pcmByteOffset / PCM_BYTES_PER_MS)
          const seekByteOffset = seekPositionMs * PCM_BYTES_PER_MS
          pcmSkipBytes = pcmByteOffset - seekByteOffset
          streamStartPositionMs = seekPositionMs
        }
      }

      effectiveHeaders = buildEffectiveHeaders()
      return true
    }

    if (req.method === 'HEAD') {
      streamResponse.writeHead(isRangeRequest ? 206 : 200, effectiveHeaders)
      streamResponse.end()
      return
    }

    if (
      isRangeRequest &&
      isWav &&
      rangeEnd < WAV_HEADER_SIZE &&
      rangeHeaderBytesToSend
    ) {
      streamResponse.writeHead(206, effectiveHeaders)
      streamResponse.end(rangeHeaderBytesToSend)
      return
    }

    if (!isLiveStream && totalPcmBytes === 0 && !isRangeRequest) {
      streamResponse.writeHead(200, effectiveHeaders)
      if (isWav) {
        streamResponse.end(createWavHeader(0))
      } else {
        streamResponse.end()
      }
      return
    }

    if (clientClosed) {
      return
    }

    const getPcmHeader = () => {
      if (isRangeRequest) return rangeHeaderBytesToSend
      if (isWav) return createWavHeader(isLiveStream ? null : totalPcmBytes)
      return undefined
    }
    const writePcmResponse = (source: DestroyableReadable): void => {
      const body = createPcmResponse(
        source,
        getPcmHeader(),
        pcmSkipBytes,
        isRangeRequest ? pcmBytesToSend : undefined
      )
      streamResponse.writeHead(isRangeRequest ? 206 : 200, effectiveHeaders)
      pipeline(body, streamResponse, (error: NodeJS.ErrnoException | null) => {
        if (
          error &&
          !clientClosed &&
          error.code !== 'ERR_STREAM_PREMATURE_CLOSE'
        ) {
          logger(
            'error',
            'LoadStream',
            `PCM output failed for ${decodedTrack.info.title}: ${error.message}`
          )
        }
        cleanup()
      })
    }

    let resolvedTrackUrl: TrackUrlResult | undefined
    const payload: LoadStreamPayload = {
      decodedTrackInfo: {
        ...decodedTrack.info,
        uri: decodedTrack.info.uri ?? ''
      },
      volume: input.volume,
      position: streamStartPositionMs,
      filters: { ...input.filters },
      itag: input.itag
    }
    if (runtime.sourceWorkerManager) {
      const transport = runtime.options.cluster?.streamTransport
      if (
        transport?.enabled &&
        transport.preset !== 'off' &&
        transport.preset !== 'full-offload' &&
        runtime.sourceWorkerManager.hasAvailableWorkers
      ) {
        try {
          resolvedTrackUrl = await getTrackUrlResult(
            runtime,
            decodedTrack,
            input.itag
          )
          if (!resolvedTrackUrl.exception)
            payload.resolvedTrackUrl = resolvedTrackUrl
        } catch (error) {
          logger(
            'debug',
            'LoadStream',
            'Worker could not resolve transport routing metadata',
            error
          )
        }
      }
      pcmStream = await runtime.sourceWorkerManager.openLoadStream(
        payload,
        requestLifetime.signal
      )
      if (clientClosed) {
        cleanup()
        return
      }
      if (pcmStream) {
        writePcmResponse(pcmStream)
        return
      }

      payload.representation = {
        header: getPcmHeader()?.toString('base64'),
        skip: pcmSkipBytes,
        length: isRangeRequest ? pcmBytesToSend : undefined
      }
      if (
        runtime.sourceWorkerManager.delegate(req, res, 'loadStream', payload, {
          statusCode: isRangeRequest ? 206 : 200,
          headers: effectiveHeaders
        })
      )
        return
    }

    if (!runtime.sources && runtime.workerManager) {
      const delegated = runtime.workerManager.delegateStream(
        req,
        res,
        {
          decodedTrackInfo: decodedTrack.info,
          volume: input.volume,
          position: streamStartPositionMs,
          filters: input.filters
        },
        {
          statusCode: isRangeRequest ? 206 : 200,
          headers: effectiveHeaders
        }
      )
      if (delegated) {
        return
      }

      sendErrorResponse(
        req,
        res,
        503,
        'Service Unavailable',
        'No available workers to stream audio.',
        parsedUrl.pathname
      )
      return
    }

    if (!runtime.sources && !runtime.workerManager) {
      sendErrorResponse(
        req,
        res,
        503,
        'Service Unavailable',
        'Sources manager is not available for loadStream.',
        parsedUrl.pathname
      )
      return
    }

    const urlResult =
      resolvedTrackUrl ??
      (await getTrackUrlResult(runtime, decodedTrack, input.itag))
    if (clientClosed) {
      return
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

    const { createAudioResource, createSeekeableAudioResource } =
      await getStreamProcessorModule()
    if (clientClosed) {
      return
    }

    const streamProcessorRuntime = runtime as StreamProcessorRuntime
    const sourceName = decodedTrack.info.sourceName
    const isHls = urlResult.protocol === 'hls'
    const isSabr = urlResult.protocol === 'sabr'
    const isLocal = sourceName === 'local'

    if (urlResult.url && !isHls && !isLocal && !isSabr) {
      const resource = (await createSeekeableAudioResource(
        'api-stream',
        urlResult.url,
        streamStartPositionMs,
        undefined,
        streamProcessorRuntime,
        input.filters,
        {
          streamInfo: urlResult,
          loudnessNormalizer: runtime.options.playback.audio?.loudnessNormalizer
        },
        input.volume / 100,
        null,
        true
      )) as StreamingAudioResource | { exception: { message: string } }

      if (clientClosed) {
        if (!('exception' in resource)) {
          destroyStream(resource.stream)
        }
        return
      }

      if ('exception' in resource) {
        sendErrorResponse(
          req,
          res,
          500,
          'Internal Server Error',
          resource.exception.message,
          parsedUrl.pathname
        )
        return
      }

      pcmStream = resource.stream

      const sourceDurationMs = (
        resource as StreamingAudioResource & {
          sourceDurationMs?: number | null
        }
      ).sourceDurationMs
      if (
        !isLiveStream &&
        typeof sourceDurationMs === 'number' &&
        Number.isFinite(sourceDurationMs) &&
        sourceDurationMs > 0 &&
        sourceDurationMs < trackDurationMs - 1
      ) {
        if (!recalculateFiniteRepresentation(sourceDurationMs)) {
          destroyStream(pcmStream)
          pcmStream = null
          streamResponse.writeHead(416, {
            'Content-Range': `bytes */${fullTrackFileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Type': 'text/plain',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers':
              'Content-Range, Accept-Ranges, Content-Length'
          })
          streamResponse.end('Requested range not satisfiable')
          return
        }
      }
    } else {
      if (!runtime.sources || !urlResult.url) {
        throw new Error(
          'Unable to fetch source stream for the requested track.'
        )
      }

      const additionalData = {
        ...(urlResult.additionalData ?? {}),
        startTime: streamStartPositionMs
      }

      const fetched = await runtime.sources.getTrackStream(
        urlResult.newTrack?.info ?? decodedTrack.info,
        urlResult.url,
        urlResult.protocol,
        additionalData
      )

      fetchedStream = acceptFetchedStream(fetched)
      if (!fetchedStream) return

      const resource = createAudioResource(
        'api-stream',
        fetchedStream,
        fetched.type ??
          (typeof urlResult.format === 'string' ? urlResult.format : 'unknown'),
        streamProcessorRuntime,
        input.filters,
        input.volume / 100,
        null,
        true,
        runtime.options.playback.audio?.loudnessNormalizer
      ) as StreamingAudioResource

      pcmStream = resource.stream
    }

    if (clientClosed) {
      cleanup()
      return
    }

    if (!pcmStream) {
      throw new Error('The audio processor did not return a PCM stream.')
    }

    writePcmResponse(pcmStream)
  } catch (error) {
    cleanup()
    const errorMessage =
      error instanceof Error ? error.message : 'Fatal loadStream error.'
    logger('error', 'LoadStream', 'Fatal handler error:', error)
    if (
      !clientClosed &&
      !streamResponse.writableEnded &&
      !streamResponse.headersSent
    ) {
      sendErrorResponse(
        req,
        res,
        500,
        'Internal Server Error',
        errorMessage,
        parsedUrl.pathname
      )
    } else if (!clientClosed && !streamResponse.writableEnded) {
      streamResponse.destroy(
        error instanceof Error ? error : new Error(errorMessage)
      )
    }
  }
}

const loadStreamRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'POST', 'HEAD', 'OPTIONS']
}

export default loadStreamRoute
