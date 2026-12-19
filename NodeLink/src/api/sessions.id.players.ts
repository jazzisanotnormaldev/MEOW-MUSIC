import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { Session } from '../typings/index.types.ts'
import type {
  CrossfadeConfig,
  FadingConfig,
  FiltersState,
  PlayerStateJSON,
  PlayerTrack,
  PlayerVoiceState,
  PlayPayload,
  TrackInfoExtended
} from '../typings/playback/player.types.ts'
import type { EncodedTrackPayload } from '../typings/utils.types.ts'
import { decodeTrack, logger, sendErrorResponse } from '../utils.ts'

interface PlayerTrackUpdateInput {
  encoded?: string | null

  identifier?: string

  userData?: PlayerTrack['userData']

  audioTrackId?: string | null

  language?: string | null
}

interface PlayerPatchPayload {
  track?: PlayerTrackUpdateInput

  nextTrack?: PlayerTrackUpdateInput | null

  encodedTrack?: string | null

  position?: number

  startTime?: number

  endTime?: number | null

  volume?: number

  paused?: boolean

  loudnessNormalizer?: boolean

  ducking?: boolean

  filters?: FiltersState

  fading?: ApiRequest['body']

  crossfade?: ApiRequest['body']

  voice?: Partial<PlayerVoiceState>
}

interface PlayerVoicePayloadInput {
  token?: string | null

  endpoint?: string | null

  sessionId?: string | null

  channelId?: string | null
}

interface PlayerTrackUpdateBodyInput {
  encoded?: string | null

  identifier?: string

  userData?: PlayerTrack['userData']

  audioTrackId?: string | null

  language?: string | null
}

interface PlayerPatchBodyInput {
  track?: ApiRequest['body']

  nextTrack?: ApiRequest['body'] | null

  encodedTrack?: string | null

  position?: number

  startTime?: number

  endTime?: number | null

  volume?: number

  paused?: boolean

  loudnessNormalizer?: boolean

  ducking?: boolean

  filters?: ApiRequest['body']

  fading?: ApiRequest['body']

  crossfade?: ApiRequest['body']

  voice?: ApiRequest['body']
}

interface FadingSectionInput {
  duration?: number

  curve?: string

  type?: string
}

interface FadingConfigInput {
  enabled?: boolean

  trackStart?: FadingSectionInput
  trackEnd?: FadingSectionInput
  trackStop?: FadingSectionInput
  seek?: FadingSectionInput
  pause?: FadingSectionInput
  resume?: FadingSectionInput

  ducking?: {
    enabled?: boolean
    duration?: number
    targetVolume?: number
    curve?: string
  }
}

interface PlayerPatchQuery {
  noReplace?: boolean
}

interface LoadedTrackResult {
  loadType: 'track' | 'empty' | string

  data: {
    encoded: string

    info: TrackInfoExtended
  }
}

interface SessionPlayerEntry {
  guildId: string
}

interface PlayersRoutePlayerManager {
  players: Map<string, SessionPlayerEntry>

  create: (
    guildId: string,
    voice?: Partial<PlayerVoiceState>
  ) => Promise<object>

  destroy: (guildId: string) => Promise<void>

  play: (
    guildId: string,
    trackPayload: PlayPayload
  ) => Promise<boolean | object>

  preload: (
    guildId: string,
    trackPayload: PlayerTrack
  ) => Promise<boolean | object>

  clearNextTrack: (guildId: string) => Promise<boolean | object>

  stop: (guildId: string) => Promise<boolean | object>

  pause: (guildId: string, shouldPause: boolean) => Promise<boolean | object>

  seek: (
    guildId: string,
    position?: number,
    endTime?: number | null
  ) => Promise<boolean | object>

  volume: (guildId: string, level: number) => Promise<boolean | object>

  setFilters: (
    guildId: string,
    filtersPayload: FiltersState
  ) => Promise<boolean | object>

  setFading: (
    guildId: string,
    fadingConfig?: FadingConfig
  ) => Promise<boolean | object>

  setCrossfade: (
    guildId: string,
    crossfadeConfig?: CrossfadeConfig
  ) => Promise<boolean | object>

  setLoudnessNormalizer: (
    guildId: string,
    enabled: boolean
  ) => Promise<boolean | object>

  setDucking: (guildId: string, enabled: boolean) => Promise<boolean | object>

  updateVoice: (
    guildId: string,
    voicePayload: Partial<PlayerVoiceState>
  ) => Promise<object | undefined>

  toJSON: (guildId: string, repairMissing?: boolean) => Promise<PlayerStateJSON>
}

type PlayersRouteSession = Omit<Session, 'players'> & {
  players: PlayersRoutePlayerManager
}

interface PlayersRouteWorkerManager {
  guildToWorker: Map<string, number>
}

interface PlayersRouteRuntime extends ApiNodelinkServer {
  sessions: {
    get: (id: string) => PlayersRouteSession | undefined
  }

  workerManager: PlayersRouteWorkerManager | null

  loadTrack?: (identifier: string) => Promise<LoadedTrackResult>
}

interface PlayersRoutePathParams {
  sessionId: string

  guildId?: string
}

function isObjectRecord(
  value: ApiRequest['body']
): value is Record<
  string,
  object | string | number | boolean | null | undefined
> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getPlayersRouteRuntime(
  nodelink: ApiNodelinkServer
): PlayersRouteRuntime | null {
  const runtime = nodelink as ApiNodelinkServer & Partial<PlayersRouteRuntime>

  if (
    !runtime.sessions ||
    typeof runtime.sessions.get !== 'function' ||
    runtime.workerManager === undefined
  ) {
    return null
  }

  return runtime as PlayersRouteRuntime
}

function getPathParams(parsedUrl: URL): PlayersRoutePathParams | null {
  const parts = parsedUrl.pathname.split('/')
  const sessionId = parts[3]
  const guildId = parts[5]

  if (!sessionId) {
    return null
  }

  if (guildId !== undefined && guildId !== '' && !/^\d{17,20}$/.test(guildId)) {
    return null
  }

  return guildId
    ? { sessionId, guildId }
    : {
        sessionId
      }
}

function getQueryParams(parsedUrl: URL): PlayerPatchQuery | null {
  const noReplaceRaw = parsedUrl.searchParams.get('noReplace')

  if (noReplaceRaw === null) {
    return {}
  }

  if (noReplaceRaw.toLowerCase() === 'true') {
    return { noReplace: true }
  }

  if (noReplaceRaw.toLowerCase() === 'false') {
    return { noReplace: false }
  }

  return null
}

function getVoicePayload(
  value: ApiRequest['body']
): Partial<PlayerVoiceState> | null {
  if (!isObjectRecord(value)) {
    return null
  }

  const payload = value as PlayerVoicePayloadInput
  const { token, endpoint, sessionId, channelId } = payload

  if (typeof token !== 'string' || token.length === 0) {
    return null
  }

  if (typeof endpoint !== 'string' || endpoint.length === 0) {
    return null
  }

  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    return null
  }

  if (
    channelId !== undefined &&
    channelId !== null &&
    typeof channelId !== 'string'
  ) {
    return null
  }

  return {
    token,
    endpoint,
    sessionId,
    channelId: typeof channelId === 'string' ? channelId : undefined
  }
}

function getTrackUpdateInput(
  value: ApiRequest['body'],
  allowNullEncoded: boolean
): PlayerTrackUpdateInput | undefined | null {
  if (value === undefined) {
    return undefined
  }

  if (value === null) {
    return allowNullEncoded ? undefined : null
  }

  if (!isObjectRecord(value)) {
    return null
  }

  const payload = value as PlayerTrackUpdateBodyInput
  const { encoded, identifier, userData, audioTrackId, language } = payload

  if (
    encoded !== undefined &&
    encoded !== null &&
    typeof encoded !== 'string'
  ) {
    return null
  }

  if (encoded === null && !allowNullEncoded) {
    return null
  }

  if (identifier !== undefined && typeof identifier !== 'string') {
    return null
  }

  if (
    audioTrackId !== undefined &&
    audioTrackId !== null &&
    typeof audioTrackId !== 'string'
  ) {
    return null
  }

  if (
    language !== undefined &&
    language !== null &&
    typeof language !== 'string'
  ) {
    return null
  }

  return {
    encoded: encoded as string | null | undefined,
    identifier: typeof identifier === 'string' ? identifier : undefined,
    userData,
    audioTrackId: typeof audioTrackId === 'string' ? audioTrackId : undefined,
    language: typeof language === 'string' ? language : undefined
  }
}

function getPlayerPatchPayload(
  body: ApiRequest['body']
): PlayerPatchPayload | null {
  if (!isObjectRecord(body)) {
    return null
  }

  const payload = body as PlayerPatchBodyInput

  const track = getTrackUpdateInput(payload.track, true)
  if (track === null) {
    return null
  }

  let nextTrack: PlayerTrackUpdateInput | null | undefined
  if (payload.nextTrack === null) {
    nextTrack = null
  } else {
    const parsedNextTrack = getTrackUpdateInput(payload.nextTrack, true)
    if (parsedNextTrack === null) {
      return null
    }
    nextTrack = parsedNextTrack
  }

  const encodedTrack = payload.encodedTrack
  if (
    encodedTrack !== undefined &&
    encodedTrack !== null &&
    typeof encodedTrack !== 'string'
  ) {
    return null
  }

  const position = payload.position ?? payload.startTime
  if (
    position !== undefined &&
    (typeof position !== 'number' || !Number.isFinite(position) || position < 0)
  ) {
    return null
  }

  const endTime = payload.endTime
  if (
    endTime !== undefined &&
    endTime !== null &&
    (typeof endTime !== 'number' || !Number.isFinite(endTime) || endTime < 0)
  ) {
    return null
  }

  const volume = payload.volume
  if (
    volume !== undefined &&
    (typeof volume !== 'number' ||
      !Number.isFinite(volume) ||
      volume < 0 ||
      volume > 1000)
  ) {
    return null
  }

  const paused = payload.paused
  if (paused !== undefined && typeof paused !== 'boolean') {
    return null
  }

  const loudnessNormalizer = payload.loudnessNormalizer
  if (
    loudnessNormalizer !== undefined &&
    typeof loudnessNormalizer !== 'boolean'
  ) {
    return null
  }

  const ducking = payload.ducking
  if (ducking !== undefined && typeof ducking !== 'boolean') {
    return null
  }

  const filtersValue = payload.filters
  if (
    filtersValue !== undefined &&
    (!filtersValue ||
      typeof filtersValue !== 'object' ||
      Array.isArray(filtersValue))
  ) {
    return null
  }

  const fading = payload.fading
  if (
    fading !== undefined &&
    (!fading || typeof fading !== 'object' || Array.isArray(fading))
  ) {
    return null
  }

  const crossfade = payload.crossfade
  if (
    crossfade !== undefined &&
    (!crossfade || typeof crossfade !== 'object' || Array.isArray(crossfade))
  ) {
    return null
  }

  const voice =
    payload.voice === undefined ? undefined : getVoicePayload(payload.voice)
  if (payload.voice !== undefined && !voice) {
    return null
  }

  return {
    track,
    nextTrack,
    encodedTrack:
      typeof encodedTrack === 'string'
        ? encodedTrack
        : encodedTrack === null
          ? null
          : undefined,
    position,
    startTime:
      typeof payload.startTime === 'number' &&
      Number.isFinite(payload.startTime)
        ? payload.startTime
        : undefined,
    endTime:
      typeof endTime === 'number'
        ? endTime
        : endTime === null
          ? null
          : undefined,
    volume,
    paused,
    loudnessNormalizer,
    ducking,
    filters: filtersValue as FiltersState | undefined,
    fading,
    crossfade,
    voice: voice ?? undefined
  }
}

function sanitizeFadingConfig(raw: ApiRequest['body']): FadingConfig {
  const safe: FadingConfig = {
    enabled: false,
    trackStart: { duration: 0, curve: 'linear', type: 'volume' },
    trackEnd: { duration: 0, curve: 'linear', type: 'volume' },
    trackStop: { duration: 0, curve: 'linear', type: 'volume' },
    seek: { duration: 0, curve: 'linear', type: 'volume' },
    pause: { duration: 0, curve: 'linear', type: 'volume' },
    resume: { duration: 0, curve: 'linear', type: 'volume' }
  }

  if (!isObjectRecord(raw)) {
    return safe
  }

  const payload = raw as FadingConfigInput
  safe.enabled = payload.enabled === true

  const updateSection = (
    key: keyof Pick<
      NonNullable<FadingConfig>,
      'trackStart' | 'trackEnd' | 'trackStop' | 'seek' | 'pause' | 'resume'
    >
  ): void => {
    const section = payload[key]
    const target = safe[key]
    if (!isObjectRecord(section) || !target) {
      return
    }

    const typedSection = section as FadingSectionInput
    const { duration, curve, type } = typedSection
    if (typeof duration === 'number' && Number.isFinite(duration)) {
      target.duration = Math.max(0, duration)
    }

    if (typeof curve === 'string') {
      target.curve = curve
    }

    if (
      type === 'volume' ||
      type === 'tape' ||
      type === 'scratch' ||
      type === 'both'
    ) {
      target.type = type
    }
  }

  updateSection('trackStart')
  updateSection('trackEnd')
  updateSection('trackStop')
  updateSection('seek')
  updateSection('pause')
  updateSection('resume')

  if (isObjectRecord(payload.ducking)) {
    const duckingInput = payload.ducking as NonNullable<
      FadingConfigInput['ducking']
    >
    safe.ducking = {
      enabled: duckingInput.enabled === true,
      duration:
        typeof duckingInput.duration === 'number' &&
        Number.isFinite(duckingInput.duration)
          ? Math.max(0, duckingInput.duration)
          : 500,
      targetVolume:
        typeof duckingInput.targetVolume === 'number' &&
        Number.isFinite(duckingInput.targetVolume)
          ? Math.max(0, Math.min(1, duckingInput.targetVolume))
          : 0.3,
      curve:
        typeof duckingInput.curve === 'string' ? duckingInput.curve : 'linear'
    }
  }

  return safe
}

function sanitizeCrossfadeConfig(raw: ApiRequest['body']): CrossfadeConfig {
  if (!isObjectRecord(raw)) return { enabled: false }

  const duration = Number(raw.duration)
  const minBufferMs = Number(raw.minBufferMs)
  const bufferMs = Number(raw.bufferMs)
  const curve = raw.curve
  const mode = raw.mode

  return {
    enabled: raw.enabled === true,
    duration: Number.isFinite(duration)
      ? Math.max(0, Math.min(30000, Math.round(duration)))
      : 5000,
    curve:
      curve === 'linear' || curve === 'sine' || curve === 'sinusoidal'
        ? curve
        : 'sinusoidal',
    mode: mode === 'stream' ? 'stream' : mode === 'smart' ? 'smart' : 'preload',
    minBufferMs: Number.isFinite(minBufferMs)
      ? Math.max(20, Math.min(30000, Math.round(minBufferMs)))
      : 250,
    bufferMs: Number.isFinite(bufferMs)
      ? Math.max(0, Math.min(30000, Math.round(bufferMs)))
      : 0
  }
}

function normalizeTrackInfo(
  decodedTrack: EncodedTrackPayload
): TrackInfoExtended {
  return {
    ...decodedTrack.info,
    uri: decodedTrack.info.uri ?? '',
    artworkUrl: decodedTrack.info.artworkUrl ?? null,
    isrc: decodedTrack.info.isrc ?? null
  }
}

function getAudioTrackId(
  trackPayload: PlayerTrackUpdateInput
): string | undefined {
  return trackPayload.language ?? trackPayload.audioTrackId ?? undefined
}

async function resolvePlayPayload(
  nodelink: PlayersRouteRuntime,
  trackPayload: PlayerTrackUpdateInput | undefined
): Promise<PlayPayload | null | undefined> {
  if (!trackPayload) {
    return undefined
  }

  if (trackPayload.encoded !== undefined) {
    if (trackPayload.encoded === null) {
      return null
    }

    const decodedTrack = decodeTrack(trackPayload.encoded.replace(/ /g, '+'))
    return {
      encoded: decodedTrack.encoded,
      info: normalizeTrackInfo(decodedTrack),
      audioTrackId: getAudioTrackId(trackPayload)
    }
  }

  if (trackPayload.identifier) {
    if (!nodelink.loadTrack) {
      throw new Error('Track identifier loading is not supported.')
    }

    const loadResult = await nodelink.loadTrack(trackPayload.identifier)
    if (loadResult.loadType !== 'track') {
      if (loadResult.loadType === 'empty') {
        throw new Error('Track identifier resolved to no tracks.')
      }

      throw new Error(
        `Track identifier resolved to ${loadResult.loadType}, expected 'track'.`
      )
    }

    return {
      encoded: loadResult.data.encoded,
      info: loadResult.data.info,
      audioTrackId: getAudioTrackId(trackPayload)
    }
  }

  return undefined
}

async function resolvePreloadPayload(
  nodelink: PlayersRouteRuntime,
  trackPayload: PlayerTrackUpdateInput | undefined
): Promise<PlayerTrack | undefined> {
  if (!trackPayload) {
    return undefined
  }

  if (trackPayload.encoded !== undefined) {
    if (trackPayload.encoded === null) {
      return undefined
    }

    const decodedTrack = decodeTrack(trackPayload.encoded.replace(/ /g, '+'))
    return {
      encoded: decodedTrack.encoded,
      info: normalizeTrackInfo(decodedTrack),
      audioTrackId: getAudioTrackId(trackPayload),
      userData: trackPayload.userData
    }
  }

  if (trackPayload.identifier && nodelink.loadTrack) {
    const loadResult = await nodelink.loadTrack(trackPayload.identifier)
    if (loadResult.loadType === 'track') {
      return {
        encoded: loadResult.data.encoded,
        info: loadResult.data.info,
        audioTrackId: getAudioTrackId(trackPayload),
        userData: trackPayload.userData
      }
    }
  }

  return undefined
}

async function handlePlayerListRequest(
  req: ApiRequest,
  res: ApiResponse,
  session: PlayersRouteSession,
  runtime: PlayersRouteRuntime,
  sendResponse: ApiSendResponse
): Promise<void> {
  if (runtime.workerManager) {
    const playerKeys = Array.from(runtime.workerManager.guildToWorker.keys())
    const sessionPlayerKeys = playerKeys.filter((key) =>
      key.startsWith(`${session.id}:`)
    )
    const guildIds = sessionPlayerKeys
      .map((key) => key.split(':')[1])
      .filter((guildId): guildId is string => typeof guildId === 'string')

    const players = await Promise.all(
      guildIds.map(async (guildId) => {
        try {
          return await session.players.toJSON(guildId)
        } catch (error) {
          const errorMessage =
            error instanceof Error
              ? error.message
              : 'Unknown player listing error'
          logger(
            'error',
            'PlayerList',
            `Failed to get player JSON for guild ${guildId}: ${errorMessage}`
          )
          return null
        }
      })
    )

    sendResponse(
      req,
      res,
      players.filter(
        (playerJson): playerJson is PlayerStateJSON => playerJson !== null
      ),
      200
    )
    return
  }

  const players = await Promise.all(
    Array.from(session.players.players.values()).map((player) =>
      session.players.toJSON(player.guildId)
    )
  )
  sendResponse(req, res, players, 200)
}

async function applyPlayerPatch(
  runtime: PlayersRouteRuntime,
  session: PlayersRouteSession,
  guildId: string,
  payload: PlayerPatchPayload,
  query: PlayerPatchQuery
): Promise<PlayerStateJSON> {
  await session.players.create(guildId)

  if (payload.voice) {
    await session.players.updateVoice(guildId, payload.voice)
  }

  if (payload.encodedTrack) {
    throw new Error(
      'The `encodedTrack` field is deprecated. Use `track.encoded` instead.'
    )
  }

  const trackToPlay = await resolvePlayPayload(runtime, payload.track)
  const stopPlayer = trackToPlay === null
  const shouldClearNextTrack =
    payload.nextTrack === null || payload.nextTrack?.encoded === null

  if (stopPlayer) {
    await session.players.stop(guildId)
  }

  if (trackToPlay && trackToPlay !== null) {
    await session.players.play(guildId, {
      ...trackToPlay,
      userData: payload.track?.userData,
      noReplace: query.noReplace,
      startTime: payload.position,
      endTime: payload.endTime ?? undefined
    })
  }

  if (shouldClearNextTrack) {
    await session.players.clearNextTrack(guildId)
  } else if (payload.nextTrack) {
    const trackToPreload = await resolvePreloadPayload(
      runtime,
      payload.nextTrack
    )
    if (trackToPreload) {
      await session.players.preload(guildId, trackToPreload)
    }
  }

  if (payload.volume !== undefined) {
    await session.players.volume(guildId, payload.volume)
  }

  if (payload.paused !== undefined) {
    await session.players.pause(guildId, payload.paused)
  }

  if (payload.position !== undefined && !trackToPlay) {
    await session.players.seek(guildId, payload.position)
  }

  if (payload.endTime !== undefined) {
    const playerState = await session.players.toJSON(guildId, true)
    await session.players.seek(
      guildId,
      playerState.state.position,
      payload.endTime
    )
  }

  if (payload.filters !== undefined) {
    await session.players.setFilters(guildId, payload.filters)
  }

  if (payload.fading !== undefined) {
    await session.players.setFading(
      guildId,
      sanitizeFadingConfig(payload.fading)
    )
  }

  if (payload.crossfade !== undefined) {
    await session.players.setCrossfade(
      guildId,
      sanitizeCrossfadeConfig(payload.crossfade)
    )
  }

  if (payload.loudnessNormalizer !== undefined) {
    await session.players.setLoudnessNormalizer(
      guildId,
      payload.loudnessNormalizer
    )
  }

  if (payload.ducking !== undefined) {
    await session.players.setDucking(guildId, payload.ducking)
  }

  return await session.players.toJSON(guildId, true)
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const runtime = getPlayersRouteRuntime(nodelink)
  if (!runtime) {
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      'Players runtime contract is incomplete.',
      parsedUrl.pathname,
      true
    )
    return
  }

  const pathParams = getPathParams(parsedUrl)
  if (!pathParams) {
    const errorMessage = 'Invalid path parameters'
    logger('warn', 'PlayerUpdate', `Invalid path parameters: ${errorMessage}`)
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      errorMessage,
      parsedUrl.pathname
    )
    return
  }

  const session = runtime.sessions.get(pathParams.sessionId)
  if (!session) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      "The provided sessionId doesn't exist.",
      parsedUrl.pathname
    )
    return
  }

  if (!pathParams.guildId) {
    if (req.method === 'GET') {
      await handlePlayerListRequest(req, res, session, runtime, sendResponse)
      return
    }

    sendErrorResponse(
      req,
      res,
      405,
      'Method Not Allowed',
      'Method Not Allowed',
      parsedUrl.pathname
    )
    return
  }

  try {
    if (req.method === 'GET') {
      sendResponse(
        req,
        res,
        await session.players.toJSON(pathParams.guildId),
        200
      )
      return
    }

    if (req.method === 'DELETE') {
      await session.players.destroy(pathParams.guildId)
      sendResponse(req, res, null, 204)
      return
    }

    if (req.method === 'PATCH') {
      const payload = getPlayerPatchPayload(req.body)
      if (!payload) {
        const errorMessage = 'Invalid payload'
        logger(
          'warn',
          'PlayerUpdate',
          `Invalid payload for guild ${pathParams.guildId}: ${errorMessage}`
        )
        sendErrorResponse(
          req,
          res,
          400,
          'Bad Request',
          errorMessage,
          parsedUrl.pathname
        )
        return
      }

      const query = getQueryParams(parsedUrl)
      if (!query) {
        sendErrorResponse(
          req,
          res,
          400,
          'Bad Request',
          'Invalid query parameters',
          parsedUrl.pathname
        )
        return
      }

      const playerJson = await applyPlayerPatch(
        runtime,
        session,
        pathParams.guildId,
        payload,
        query
      )
      sendResponse(req, res, playerJson, 200)
      return
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Unhandled player error'

    if (
      errorMessage.toLowerCase().includes('player not found') ||
      errorMessage.toLowerCase().includes('player not assigned')
    ) {
      sendErrorResponse(
        req,
        res,
        404,
        'Not Found',
        errorMessage,
        parsedUrl.pathname
      )
      return
    }

    logger('error', 'PlayerUpdate', `Unhandled error: ${errorMessage}`, error)
    sendErrorResponse(
      req,
      res,
      500,
      'Internal Server Error',
      errorMessage,
      parsedUrl.pathname,
      true
    )
    return
  }

  sendErrorResponse(
    req,
    res,
    405,
    'Method Not Allowed',
    'Method Not Allowed',
    parsedUrl.pathname
  )
}

const playersRoute: ApiRouteModule = {
  handler,
  methods: ['GET', 'DELETE', 'PATCH']
}

export default playersRoute
