export interface TrackCacheEntry<T = unknown> {
  value: T

  expiresAt: number | null
}
