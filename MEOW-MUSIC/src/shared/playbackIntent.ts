const DEFAULT_SUPPRESS_MS = 20_000

const suppressedUntil = new Map<string, number>()

export const suppressAutoResume = (
  guildId: string | null | undefined,
  durationMs = DEFAULT_SUPPRESS_MS
): void => {
  if (!guildId) return
  suppressedUntil.set(String(guildId), Date.now() + durationMs)
}

export const isAutoResumeSuppressed = (
  guildId: string | null | undefined
): boolean => {
  if (!guildId) return false
  const until = suppressedUntil.get(String(guildId)) ?? 0
  if (until === 0) return false
  if (Date.now() >= until) {
    suppressedUntil.delete(String(guildId))
    return false
  }
  return true
}

export const clearAutoResumeSuppression = (
  guildId: string | null | undefined
): void => {
  if (!guildId) return
  suppressedUntil.delete(String(guildId))
}

const autoplaySuppressedUntil = new Map<string, number>()

export const suppressAutoplay = (
  guildId: string | null | undefined,
  durationMs = 120_000
): void => {
  if (!guildId) return
  autoplaySuppressedUntil.set(String(guildId), Date.now() + durationMs)
}

export const isAutoplaySuppressed = (
  guildId: string | null | undefined
): boolean => {
  if (!guildId) return false
  const until = autoplaySuppressedUntil.get(String(guildId)) ?? 0
  if (until === 0) return false
  if (Date.now() >= until) {
    autoplaySuppressedUntil.delete(String(guildId))
    return false
  }
  return true
}

export const clearAutoplaySuppression = (
  guildId: string | null | undefined
): void => {
  if (!guildId) return
  autoplaySuppressedUntil.delete(String(guildId))
}

export type StoppablePlayer = {
  destroyed?: boolean
  playing?: boolean
  paused?: boolean
  queue?: { size?: number; clear?: () => void }
  stop?: () => unknown
  pause?: (paused: boolean) => unknown
  isAutoplayEnabled?: boolean
  setAutoplay?: (enabled: boolean) => unknown
}

export const stopPlayback = (
  player: StoppablePlayer | null | undefined,
  guildId?: string | null,
  suppressMs = 120_000
): boolean => {
  if (!player || player.destroyed) return false
  suppressAutoResume(guildId, suppressMs)
  suppressAutoplay(guildId, suppressMs)

  try {
    player.queue?.clear?.()
  } catch {}
  try {
    player.setAutoplay?.(false)
  } catch {}
  if (player.paused) {
    try {
      player.pause?.(false)
    } catch {}
  }
  try {
    player.stop?.()
  } catch {}
  return true
}
