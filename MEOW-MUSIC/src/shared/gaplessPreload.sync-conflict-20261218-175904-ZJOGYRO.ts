import { getNextTrack } from './nowPlaying.ts'
import { getTransitionSeconds } from './transitionFade.ts'

const PRELOAD_LEAD_MS = 12_000
const preloadLeadMs = (guildId: string): number => {
  const seconds = getTransitionSeconds(guildId)
  if (seconds <= 0) return PRELOAD_LEAD_MS
  return Math.min(45_000, 20_000 + seconds * 3_000)
}
const MIN_PRELOAD_DELAY_MS = 1_500
const MAX_PRELOAD_DELAY_MS = 15 * 60_000

type PreloadTrack = {
  track?: string | null
  encoded?: string | null
  title?: string
  duration?: number
  isStream?: boolean
  info?: { title?: string; length?: number; isStream?: boolean }
}

type PreloadRest = {
  sessionId?: string | null
  makeRequest?: (
    method: string,
    endpoint: string,
    body?: unknown
  ) => Promise<unknown>
}

export type PreloadPlayer = {
  guildId?: string
  destroyed?: boolean
  paused?: boolean
  position?: number
  endTime?: number
  queue?: unknown
  nodes?: { rest?: PreloadRest }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()

export const clearGaplessPreload = (guildId: string): void => {
  const timer = timers.get(guildId)
  if (timer) clearTimeout(timer)
  timers.delete(guildId)
}

const encodedOf = (track?: PreloadTrack | null): string | null =>
  track?.track ?? track?.encoded ?? null

const titleOf = (track?: PreloadTrack | null): string =>
  String(track?.info?.title ?? track?.title ?? 'next track')

const lengthOf = (track?: PreloadTrack | null): number =>
  Number(track?.info?.length ?? track?.duration ?? 0)

const isStreamOf = (track?: PreloadTrack | null): boolean =>
  Boolean(track?.info?.isStream ?? track?.isStream)

const sendPreload = async (
  player: PreloadPlayer,
  encoded: string,
  title: string,
  log?: (message: string) => void,
  requireQueueMatch = true
): Promise<void> => {
  if (player.destroyed || player.paused) return
  const rest = player.nodes?.rest
  const guildId = String(player.guildId ?? '')
  if (!guildId || !rest?.sessionId || typeof rest.makeRequest !== 'function')
    return
  if (requireQueueMatch) {
    const next = getNextTrack(player.queue as never) as PreloadTrack | null
    if (!next || encodedOf(next) !== encoded) return
  }

  await rest.makeRequest(
    'PATCH',
    `/v4/sessions/${rest.sessionId}/players/${guildId}`,
    { nextTrack: { encoded, userData: { gaplessClientDriven: true } } }
  )
  log?.(`[Gapless] guild=${guildId} preloaded next "${title}"`)
}

export const preloadTrackResource = async (
  player: PreloadPlayer,
  track: PreloadTrack,
  log?: (message: string) => void
): Promise<void> => {
  const encoded = encodedOf(track)
  if (!encoded) return
  await sendPreload(player, encoded, titleOf(track), log, false)
}

export const scheduleGaplessPreload = (
  player: PreloadPlayer,
  currentTrack: PreloadTrack | null | undefined,
  log?: (message: string) => void
): void => {
  const guildId = String(player?.guildId ?? '')
  if (!guildId) return
  clearGaplessPreload(guildId)

  const next = getNextTrack(player.queue as never) as PreloadTrack | null
  const encoded = encodedOf(next)
  if (isStreamOf(currentTrack)) return
  if (next && isStreamOf(next)) return

  const length = Number(player.endTime || lengthOf(currentTrack))
  const remaining = length - Number(player.position ?? 0)

  const delay =
    next && encoded && length > 0 && remaining > 0
      ? Math.min(
          MAX_PRELOAD_DELAY_MS,
          Math.max(MIN_PRELOAD_DELAY_MS, remaining - preloadLeadMs(guildId))
        )
      : MIN_PRELOAD_DELAY_MS

  const retryMs = 3000
  const arm = (waitMs: number) => {
    const timer = setTimeout(tick, waitMs)
    timer.unref?.()
    timers.set(guildId, timer)
  }
  const tick = () => {
    timers.delete(guildId)
    if (player.destroyed || player.paused) return

    const next = getNextTrack(player.queue as never) as PreloadTrack | null
    const encoded = encodedOf(next)
    if (!next || !encoded) {
      const length = Number(player.endTime || lengthOf(currentTrack))
      const left = length > 0 ? length - Number(player.position ?? 0) : Number.POSITIVE_INFINITY
      if (left > 2000) arm(retryMs)
      return
    }

    const length = Number(player.endTime || lengthOf(currentTrack))
    const left = length > 0 ? length - Number(player.position ?? 0) : 0
    const lead = preloadLeadMs(guildId)
    if (length > 0 && left > lead + 5000) {
      arm(Math.min(MAX_PRELOAD_DELAY_MS, left - lead))
      return
    }

    void sendPreload(player, encoded, titleOf(next), log).catch((error) => {
      log?.(`[Gapless] preload failed for guild=${guildId}: ${String(error)}`)
    })
  }
  arm(delay)
}
