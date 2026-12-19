
export type SkippablePlayer = {
  destroyed?: boolean
  playing?: boolean
  current?: unknown
  queue?: { size?: number }
  isAutoplayEnabled?: boolean
  skip?: (target?: unknown) => unknown
}

export type SkipOutcome =
  | 'skipped'
  | 'autoplay'
  | 'empty'
  | 'autoplay-failed'
  | 'not-playing'
  | 'unchanged'

const DEFAULT_VERIFY_MS = 1_400
const AUTOPLAY_VERIFY_MS = 12_000

const trySkip = (player: SkippablePlayer): boolean => {
  try {
    player.skip?.()
    return true
  } catch {
    return false
  }
}

export const skipMessageFor = (
  outcome: SkipOutcome,
  strings?: Record<string, string | undefined> | null
): string => {
  switch (outcome) {
    case 'skipped':
      return strings?.skipped || '⏭️ Skipped to the next track.'
    case 'autoplay':
      return (
        strings?.autoplayStarted ||
        '🔄 Queue is empty — autoplay started a new track.'
      )
    case 'empty':
      return strings?.queueEmpty || '❌ The queue is empty.'
    case 'autoplay-failed':
      return (
        strings?.autoplayEmpty ||
        '⏳ Queue is empty and autoplay found nothing to play.'
      )
    default:
      return (
        strings?.nodeReconnecting ||
        '⏳ NodeLink is not responding — playback will resume automatically.'
      )
  }
}

export const skipTrack = async (
  player: SkippablePlayer | null | undefined,
  options: {
    verifyMs?: number
    autoplayVerifyMs?: number
    sleep?: (ms: number) => Promise<void>
  } = {}
): Promise<SkipOutcome> => {
  if (!player || player.destroyed) return 'not-playing'

  if (player.playing !== true) {
    trySkip(player)
    return 'not-playing'
  }

  const queueSize = Number(player.queue?.size ?? 0)
  const autoplayOn = player.isAutoplayEnabled === true
  if (queueSize === 0 && !autoplayOn) return 'empty'

  const expectAutoplay = queueSize === 0 && autoplayOn

  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const verifyMs = expectAutoplay
    ? (options.autoplayVerifyMs ?? AUTOPLAY_VERIFY_MS)
    : (options.verifyMs ?? DEFAULT_VERIFY_MS)

  const beforeCurrent = player.current
  const beforeQueue = queueSize

  if (!trySkip(player)) {
    return expectAutoplay ? 'autoplay-failed' : 'unchanged'
  }

  const moved = (): boolean => {
    const size = Number(player.queue?.size ?? 0)
    if (size < beforeQueue) return true
    const current = player.current
    if (!current) return false
    return current !== beforeCurrent
  }

  const deadline = Date.now() + verifyMs
  while (Date.now() < deadline) {
    await sleep(180)
    if (moved()) return expectAutoplay ? 'autoplay' : 'skipped'
  }

  return expectAutoplay ? 'autoplay-failed' : 'unchanged'
}
