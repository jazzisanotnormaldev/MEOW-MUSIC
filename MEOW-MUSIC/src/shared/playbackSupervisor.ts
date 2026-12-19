
export const PLAYBACK_SUPERVISOR_INTERVAL = 5_000
export const PLAYBACK_RESUME_MIN_GAP_MS = 6_000
export const PLAYBACK_MAX_RESUMES_PER_TRACK = 3
export const PLAYBACK_VOICE_RECOVER_MS = 12_000
export const PLAYBACK_MAX_VOICE_RECOVERIES = 2
export const PLAYBACK_STALL_MS = 45_000
const PLAYBACK_PROGRESS_EPSILON_MS = 250

export type SupervisedTrack = {
  info?: {
    uri?: string
    identifier?: string
    title?: string
    length?: number
  }
  uri?: string
  title?: string
  length?: number
}

export type SupervisedPlayer<TTrack = SupervisedTrack> = {
  guildId: string
  destroyed?: boolean
  playing?: boolean
  paused?: boolean
  connected?: boolean
  voiceChannel?: string | null
  deaf?: boolean
  mute?: boolean
  connection?: {
    sessionId?: string | null
    resendVoiceUpdate?: (force?: boolean) => unknown
    _lastEndpoint?: string | null
    _lastSentVoiceKey?: string
  } | null
  position?: number
  current?: TTrack | null
  queue?: { size?: number }
  connect?: (options: {
    guildId: string
    voiceChannel: string
    deaf?: boolean
    mute?: boolean
  }) => unknown
  play?: (
    track?: TTrack | null,
    options?: { startTime?: number }
  ) => Promise<unknown> | unknown
}

export type SupervisorAction =
  | 'skipped'
  | 'queue'
  | 'resumed'
  | 'reconnected'
  | 'exhausted'

type ResumeState = {
  trackKey: string
  attempts: number
  lastAt: number
  voiceStallSince?: number
  voiceRecoveries?: number
}

const resumeStates = new Map<string, ResumeState>()

type ProgressState = { trackKey: string; position: number; at: number }
const progressStates = new Map<string, ProgressState>()

const lastGoodPositions = new Map<string, number>()

export const rememberPlaybackPosition = (
  guildId: string | null | undefined,
  position: number
): void => {
  if (!guildId) return
  const value = Number(position)
  if (Number.isFinite(value) && value > 0)
    lastGoodPositions.set(String(guildId), value)
}

export const getRememberedPlaybackPosition = (
  guildId: string | null | undefined
): number => (guildId ? (lastGoodPositions.get(String(guildId)) ?? 0) : 0)

const resolveResumePosition = (
  guildId: string,
  reported: number,
  track: SupervisedTrack | null
): number => {
  const remembered = lastGoodPositions.get(guildId) ?? 0
  let position = reported > 0 ? reported : remembered

  const length = Number(track?.info?.length ?? track?.length ?? 0)
  if (length > 0 && position >= length - 2_000) position = 0
  return Math.max(0, Math.floor(position))
}

const observeProgress = (
  guildId: string,
  track: SupervisedTrack,
  position: number,
  at: number
): { stalled: boolean; key: string } => {
  const key = trackKeyOf(track)
  const previous = progressStates.get(guildId)

  if (!previous || previous.trackKey !== key) {
    progressStates.set(guildId, { trackKey: key, position, at })
    return { stalled: false, key }
  }

  if (position > previous.position + PLAYBACK_PROGRESS_EPSILON_MS) {
    previous.position = position
    previous.at = at
    return { stalled: false, key }
  }

  return { stalled: at - previous.at >= PLAYBACK_STALL_MS, key }
}

export const trackKeyOf = (track: SupervisedTrack | null | undefined): string =>
  [
    track?.info?.uri ?? track?.uri,
    track?.info?.identifier,
    track?.info?.title ?? track?.title
  ]
    .filter(Boolean)
    .join('|')

export const resetResumeState = (
  guildId: string | null | undefined,
  trackKey?: string
): void => {
  if (!guildId) return
  progressStates.delete(String(guildId))
  if (!trackKey) {
    resumeStates.delete(String(guildId))
    lastGoodPositions.delete(String(guildId))
    return
  }
  resumeStates.set(String(guildId), { trackKey, attempts: 0, lastAt: 0 })
  lastGoodPositions.delete(String(guildId))
}

export const getResumeState = (
  guildId: string | null | undefined
): ResumeState | undefined => {
  if (!guildId) return undefined
  return resumeStates.get(String(guildId))
}

export const clearResumeStates = (): void => {
  resumeStates.clear()
  lastGoodPositions.clear()
  recentResumes.clear()
  progressStates.clear()
}

export const tryConsumeLastTrackResume = (
  guildId: string | null | undefined,
  trackKey: string,
  now: number = Date.now()
): boolean => {
  if (!guildId || !trackKey) return false
  const id = String(guildId)
  let state = resumeStates.get(id)
  if (!state || state.trackKey !== trackKey) {
    state = { trackKey, attempts: 0, lastAt: 0 }
    resumeStates.set(id, state)
  }
  if (state.attempts >= PLAYBACK_MAX_RESUMES_PER_TRACK) return false
  if (now - state.lastAt < PLAYBACK_RESUME_MIN_GAP_MS) return false
  state.attempts += 1
  state.lastAt = now
  return true
}

export const armPlaybackRecovery = (): number => {
  let armed = 0
  for (const state of resumeStates.values()) {
    if (state.attempts === 0 && state.lastAt === 0) continue
    state.attempts = 0
    state.lastAt = 0
    state.voiceStallSince = undefined
    state.voiceRecoveries = 0
    armed += 1
  }
  progressStates.clear()
  return armed
}

const recentResumes = new Map<string, number>()
const SUPERVISOR_RESUME_WINDOW_MS = 15_000

export const markSupervisorResume = (guildId: string): void => {
  recentResumes.set(guildId, Date.now())
}

export const consumeSupervisorResume = (
  guildId: string | null | undefined
): boolean => {
  if (!guildId) return false
  const id = String(guildId)
  const at = recentResumes.get(id)
  if (at === undefined) return false
  recentResumes.delete(id)
  return Date.now() - at <= SUPERVISOR_RESUME_WINDOW_MS
}

const refreshVoiceSession = <TTrack>(
  player: SupervisedPlayer<TTrack>,
  logError: (message: string, error: unknown) => void
): boolean => {
  const guildId = String(player.guildId)
  if (!player.voiceChannel) return false

  const conn = player.connection
  if (conn) {
    try {
      conn._lastEndpoint = null
      conn._lastSentVoiceKey = ''
    } catch {}
  }
  try {
    conn?.resendVoiceUpdate?.(true)
  } catch (error) {
    logError(`[Playback] guild=${guildId} voice resend failed:`, error)
  }

  try {
    player.connect?.({
      guildId,
      voiceChannel: player.voiceChannel,
      deaf: player.deaf ?? true,
      mute: player.mute ?? false
    })
    return true
  } catch (error) {
    logError(`[Playback] guild=${guildId} reconnect failed:`, error)
    return false
  }
}

export const resumeGuildPlayback = async <TTrack = SupervisedTrack>(
  player: SupervisedPlayer<TTrack> | null | undefined,
  deps: {
    isSuppressed?: (guildId: string) => boolean
    now?: () => number
    log?: (message: string) => void
    logError?: (message: string, error: unknown) => void
    apply?: boolean
  } = {}
): Promise<SupervisorAction> => {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message: string) => console.warn(message))
  const logError =
    deps.logError ??
    ((message: string, error: unknown) => console.error(message, error))
  const apply = deps.apply === true

  if (!player || player.destroyed) return 'skipped'

  const guildId = String(player.guildId)

  if (player.paused) {
    progressStates.delete(guildId)
    return 'skipped'
  }
  if (deps.isSuppressed?.(guildId)) {
    progressStates.delete(guildId)
    return 'skipped'
  }

  const voiceSessionMissing =
    player.connection != null && !player.connection.sessionId
  if (player.playing && (player.connected === false || voiceSessionMissing)) {
    const recovering = player as unknown as Record<string, unknown>
    if (
      recovering['_reconnecting'] ||
      recovering['_resuming'] ||
      recovering['_voiceRecovering']
    )
      return 'skipped'

    const track = player.current ?? null
    if (!track) return 'skipped'

    let state = resumeStates.get(guildId)
    if (!state) {
      state = {
        trackKey: trackKeyOf(track as SupervisedTrack | null),
        attempts: 0,
        lastAt: 0
      }
      resumeStates.set(guildId, state)
    }
    if (state.voiceStallSince === undefined) {
      state.voiceStallSince = now()
      return 'skipped'
    }
    if (now() - state.voiceStallSince < PLAYBACK_VOICE_RECOVER_MS)
      return 'skipped'
    if ((state.voiceRecoveries ?? 0) >= PLAYBACK_MAX_VOICE_RECOVERIES)
      return 'exhausted'
    if (!player.voiceChannel) return 'skipped'

    state.voiceStallSince = undefined
    state.voiceRecoveries = (state.voiceRecoveries ?? 0) + 1

    const position = resolveResumePosition(
      guildId,
      Number(player.position ?? 0),
      track as SupervisedTrack | null
    )
    log(
      `[Playback] guild=${guildId} voice connection lost while "playing"; reconnecting and resuming at ${position}ms (attempt ${state.voiceRecoveries}/${PLAYBACK_MAX_VOICE_RECOVERIES}).`
    )

    if (!apply) {
      log(
        `[Playback] guild=${guildId} would reconnect + replay at ${position}ms (dry run; set PLAYBACK_AUTO_RECOVER=true to enable).`
      )
      return 'reconnected'
    }

    if (!refreshVoiceSession(player, logError)) return 'skipped'

    try {
      markSupervisorResume(guildId)
      progressStates.delete(guildId)
      await player.play?.(track, { startTime: position })
    } catch (error) {
      logError(
        `[Playback] guild=${guildId} replay after reconnect failed:`,
        error
      )
    }
    return 'reconnected'
  }

  if (player.playing) {
    const state = resumeStates.get(guildId)
    if (state) state.voiceStallSince = undefined

    const track = player.current ?? null
    const position = Number(player.position ?? 0)
    rememberPlaybackPosition(guildId, position)

    if (!track) {
      progressStates.delete(guildId)
      return 'skipped'
    }

    const progress = observeProgress(
      guildId,
      track as SupervisedTrack,
      position,
      now()
    )
    if (!progress.stalled) return 'skipped'

    let stallState = resumeStates.get(guildId)
    if (!stallState || stallState.trackKey !== progress.key) {
      stallState = { trackKey: progress.key, attempts: 0, lastAt: 0 }
      resumeStates.set(guildId, stallState)
    }
    if (stallState.attempts >= PLAYBACK_MAX_RESUMES_PER_TRACK)
      return 'exhausted'
    if (now() - stallState.lastAt < PLAYBACK_RESUME_MIN_GAP_MS) return 'skipped'

    const resumeAt = resolveResumePosition(
      guildId,
      position,
      track as SupervisedTrack
    )
    log(
      `[Playback] guild=${guildId} stalled at ${position}ms while "playing"; ${
        apply ? 'resuming' : 'would resume'
      } same track from ${resumeAt}ms (attempt ${
        stallState.attempts + 1
      }/${PLAYBACK_MAX_RESUMES_PER_TRACK}).`
    )
    if (!apply) return 'resumed'

    stallState.attempts += 1
    stallState.lastAt = now()
    progressStates.set(guildId, {
      trackKey: progress.key,
      position,
      at: now()
    })

    try {
      markSupervisorResume(guildId)
      await player.play?.(track, { startTime: resumeAt })
    } catch (error) {
      logError(`[Playback] guild=${guildId} stall resume failed:`, error)
    }
    return 'resumed'
  }

  const track = player.current ?? null
  const queueSize = player.queue?.size ?? 0

  if (!track) {
    if (queueSize <= 0) return 'skipped'

    const state = resumeStates.get(guildId)
    const at = now()
    if (state && at - state.lastAt < PLAYBACK_RESUME_MIN_GAP_MS)
      return 'skipped'
    if (state && state.attempts >= PLAYBACK_MAX_RESUMES_PER_TRACK)
      return 'exhausted'

    resumeStates.set(guildId, {
      trackKey: 'queue',
      attempts: (state?.attempts ?? 0) + 1,
      lastAt: at
    })

    log(
      `[Playback] guild=${guildId} idle with ${queueSize} queued track(s); ${apply ? 'starting queue' : 'would start queue (dry run)'}.`
    )
    if (!apply) return 'queue'
    try {
      if (voiceSessionMissing) refreshVoiceSession(player, logError)
      await player.play?.()
    } catch (error) {
      logError(`[Playback] guild=${guildId} queue start failed:`, error)
    }
    return 'queue'
  }

  const trackKey = trackKeyOf(track as SupervisedTrack | null)
  let state = resumeStates.get(guildId)
  if (!state || state.trackKey !== trackKey) {
    state = { trackKey, attempts: 0, lastAt: 0 }
    resumeStates.set(guildId, state)
  }

  if (state.attempts >= PLAYBACK_MAX_RESUMES_PER_TRACK) return 'exhausted'

  const at = now()
  if (at - state.lastAt < PLAYBACK_RESUME_MIN_GAP_MS) return 'skipped'

  state.attempts += 1
  state.lastAt = at

  const position = resolveResumePosition(
    guildId,
    Number(player.position ?? 0),
    track as SupervisedTrack | null
  )
  log(
    `[Playback] guild=${guildId} stream stopped at ${position}ms; ${apply ? 'resuming' : 'would resume'} same track (attempt ${state.attempts}/${PLAYBACK_MAX_RESUMES_PER_TRACK}).`
  )

  if (!apply) return 'resumed'

  try {
    markSupervisorResume(guildId)
    if (voiceSessionMissing) refreshVoiceSession(player, logError)
    await player.play?.(track, { startTime: position })
  } catch (error) {
    logError(`[Playback] guild=${guildId} resume failed:`, error)
  }
  return 'resumed'
}
