import type { NodelinkConfig } from '../typings/config/config.types.ts'
import BaseCacheManager from './baseCacheManager.ts'

const TRACK_CACHE_SALT = 'nodelink-track-salt'
const DEFAULT_CACHE_FILE = './.cache/tracks.bin'
const DEFAULT_SAVE_DELAY_MS = 5000
const DEFAULT_TTL_MS = 1000 * 60 * 60 * 6
const DEFAULT_MAX_ENTRIES = 5000
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 1000

type TrackCacheContext = {
  options: NodelinkConfig
}

const _isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export default class TrackCacheManager extends BaseCacheManager<unknown> {
  private readonly nodelink: TrackCacheContext

  constructor(
    nodelink: TrackCacheContext,
    overrides?: { maxHotEntries?: number }
  ) {
    const password = TrackCacheManager._resolvePassword(nodelink.options)
    const cacheOptions = TrackCacheManager._resolveCacheOptions(
      nodelink.options
    )

    super({
      name: 'TrackCache',
      passwordHashKey: password,
      salt: TRACK_CACHE_SALT,
      filePath: DEFAULT_CACHE_FILE,
      saveDelayMs: DEFAULT_SAVE_DELAY_MS,
      cleanupIntervalMs: cacheOptions.cleanupIntervalMs,
      maxEntries: cacheOptions.maxEntries,
      maxHotEntries: overrides?.maxHotEntries,
      diskCacheEnabled: nodelink.options.cache?.diskEnabled ?? true
    })

    this.nodelink = nodelink
  }

  get<T = unknown>(
    source: string,
    identifier: string,
    options?: { shared?: boolean }
  ): T | null {
    const entry = this._getValidEntry(
      `${source}:${identifier}`,
      options?.shared
    )
    return entry ? (entry.value as T) : null
  }

  set<T = unknown>(
    source: string,
    identifier: string,
    value: T,
    ttlMs: number = DEFAULT_TTL_MS
  ): void {
    const key = `${source}:${identifier}`
    this._setEntry(key, value, ttlMs)
  }

  delete(source: string, identifier: string): boolean {
    const key = `${source}:${identifier}`
    return this._deleteEntry(key)
  }

  get supportsSharedUpdates(): boolean {
    return this._canUpdateSharedEntries
  }

  updateShared<Value, Result>(
    source: string,
    identifier: string,
    initial: Value,
    update: (value: Value) => Result,
    expiration: (value: Value) => number | null
  ): Result {
    return this._updateSharedEntry(
      `${source}:${identifier}`,
      initial,
      update,
      expiration
    )
  }

  private static _resolveCacheOptions(options: NodelinkConfig): {
    maxEntries: number
    cleanupIntervalMs: number
  } {
    const playback = options.playback

    const maxEntriesRaw = playback.maxPlaylistLength
    const cleanupIntervalRaw = playback.statsUpdateInterval

    const maxEntries =
      typeof maxEntriesRaw === 'number' && Number.isFinite(maxEntriesRaw)
        ? Math.max(100, Math.floor(maxEntriesRaw))
        : DEFAULT_MAX_ENTRIES
    const cleanupIntervalMs =
      typeof cleanupIntervalRaw === 'number' &&
      Number.isFinite(cleanupIntervalRaw)
        ? Math.max(1000, Math.floor(cleanupIntervalRaw))
        : DEFAULT_CLEANUP_INTERVAL_MS

    return { maxEntries, cleanupIntervalMs }
  }

  private static _resolvePassword(options: NodelinkConfig): string {
    const password = options.server?.password
    if (!password) {
      throw new Error('TrackCacheManager requires options.server.password')
    }
    return password
  }
}
