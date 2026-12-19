import { updateGuildSettingsSync } from '../utils/db_helper.ts'
import type { PlayerLike } from './helperTypes.ts'
import { getQueueLength, normalizeLoop } from './nowPlaying.ts'

export const SEEK_STEP_MS = 10_000
const SEEK_END_GUARD_MS = 1_000

export type PlayerControlResult = {
  message: string
  shouldUpdate: boolean
}

export const clampSeekTarget = (
  player: PlayerLike,
  targetMs: number
): number => {
  const length = Number(
    player.current?.info?.length ?? player.current?.length ?? 0
  )
  const target = Math.max(0, targetMs)
  if (length <= 0) return target
  return Math.min(target, Math.max(0, length - SEEK_END_GUARD_MS))
}

export const seekPlayer = (
  player: PlayerLike,
  deltaMs: number
): PlayerControlResult => {
  if (typeof player.seek !== 'function') {
    return {
      message: '❌ Seeking is not available right now.',
      shouldUpdate: false
    }
  }

  const position = Math.max(0, Number(player.position ?? 0))
  const target = clampSeekTarget(player, position + deltaMs)

  if (Math.abs(target - position) < 500) {
    return {
      message:
        deltaMs < 0 ? '⏪ Already at the start.' : '⏩ Already at the end.',
      shouldUpdate: false
    }
  }

  player.seek(target)
  const seconds = Math.round(Math.abs(target - position) / 1000)
  return {
    message: `${deltaMs < 0 ? '⏪ Rewound' : '⏩ Forwarded'} ${seconds}s.`,
    shouldUpdate: true
  }
}

export const cyclePlayerLoop = (player: PlayerLike): PlayerControlResult => {
  const current = normalizeLoop(player.loop)
  const next =
    current === 'none' ? 'track' : current === 'track' ? 'queue' : 'none'
  const setLoop = (
    player as PlayerLike & {
      setLoop?: (mode: 'none' | 'track' | 'queue') => unknown
    }
  ).setLoop
  if (typeof setLoop !== 'function') {
    return {
      message: '❌ Loop control is not available right now.',
      shouldUpdate: false
    }
  }

  setLoop.call(player, next)
  const label =
    next === 'none' ? 'off' : next === 'track' ? 'this song' : 'the queue'
  return { message: `🔁 Loop: **${label}**`, shouldUpdate: true }
}

export const shufflePlayerQueue = (player: PlayerLike): PlayerControlResult => {
  const shuffle = player.queue?.shuffle
  if (typeof shuffle !== 'function') {
    return {
      message: '❌ Shuffling is not available right now.',
      shouldUpdate: false
    }
  }
  if (getQueueLength(player.queue) < 2) {
    return {
      message: '🔀 Need at least 2 queued songs to shuffle.',
      shouldUpdate: false
    }
  }

  shuffle.call(player.queue)
  return { message: '🔀 Queue shuffled.', shouldUpdate: true }
}

export const togglePlayerAutoplay = (
  player: PlayerLike
): PlayerControlResult => {
  const next = player.isAutoplayEnabled !== true
  player.setAutoplay?.(next)

  const guildId = String(player.guildId ?? '')
  if (guildId) {
    try {
      updateGuildSettingsSync(guildId, { autoplayEnabled: next })
    } catch {}
  }

  return {
    message: next ? '♾️ Autoplay **enabled**.' : '⏹️ Autoplay **disabled**.',
    shouldUpdate: true
  }
}
