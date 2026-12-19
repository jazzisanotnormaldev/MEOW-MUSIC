import type { Track } from 'aqualink'
import { lru } from 'tiny-lru'

const SOCKET_CLOSE_LOG_WINDOW_MS = 30_000

export const state = {
  presenceInterval: null as NodeJS.Timeout | null,
  voiceStatusUpdates: lru<number>(500, 3_600_000),
  nowPlayingInflight: lru<Promise<void>>(500, 3_600_000),
  nowPlayingLastStart: lru<{ trackKey: string; at: number }>(500, 3_600_000),
  lastTracks: lru<Track>(500, 3_600_000),
  socketCloseLogs: lru<number>(1000, SOCKET_CLOSE_LOG_WINDOW_MS),
  lastErrorLog: 0,
  cachedGuildCount: 0,
  cachedUserCount: 0,
  lastCountUpdate: 0
}

export { SOCKET_CLOSE_LOG_WINDOW_MS }
