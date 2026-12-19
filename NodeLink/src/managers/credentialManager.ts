import type { NodelinkConfig } from '../typings/config/config.types.ts'
import type {
  CredentialEntry,
  CredentialManagerStats
} from '../typings/modules/credential.types.ts'
import BaseCacheManager from './baseCacheManager.ts'

const CREDENTIALS_SALT = 'nodelink-salt'
const CREDENTIALS_VERSION = 1
const DEFAULT_SAVE_DELAY_MS = 1000
const DEFAULT_CREDENTIALS_PATH = './.cache/credentials.bin'
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 1000

type CredentialManagerContext = {
  options: NodelinkConfig
}

const _isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export default class CredentialManager extends BaseCacheManager<unknown> {
  private readonly nodelink: CredentialManagerContext

  constructor(nodelink: CredentialManagerContext) {
    const password = CredentialManager._resolvePassword(nodelink.options)

    super({
      name: 'Credentials',
      passwordHashKey: password,
      salt: CREDENTIALS_SALT,
      filePath: DEFAULT_CREDENTIALS_PATH,
      saveDelayMs: DEFAULT_SAVE_DELAY_MS,
      cleanupIntervalMs: DEFAULT_CLEANUP_INTERVAL_MS,
      version: CREDENTIALS_VERSION,
      diskCacheEnabled: nodelink.options.cache?.diskEnabled ?? true
    })

    this.nodelink = nodelink
  }

  get<T = unknown>(key: string): T | null {
    const entry = this._getValidEntry(key)
    return entry ? (entry.value as T) : null
  }

  getEntry<T = unknown>(key: string): CredentialEntry<T> | null {
    const entry = this._getValidEntry(key)
    if (!entry) return null
    return {
      ...(entry as unknown as CredentialEntry<T>)
    }
  }

  set<T = unknown>(key: string, value: T, ttlMs = 0): void {
    this._setEntry(key, value, ttlMs)
  }

  delete(key: string): boolean {
    return this._deleteEntry(key)
  }

  has(key: string): boolean {
    return this._getValidEntry(key) !== null
  }

  getStats(): CredentialManagerStats {
    const now = Date.now()
    let expiredEntries = 0
    for (const entry of this.cache.values()) {
      if (entry.expiresAt && now > entry.expiresAt) expiredEntries++
    }
    return {
      totalEntries: this.cache.size,
      expiredEntries,
      lastLoadedAt: this.lastLoadedAt ?? undefined,
      lastSavedAt: this.lastSavedAt ?? undefined
    }
  }

  private static _resolvePassword(options: NodelinkConfig): string {
    const password = options.server?.password
    if (!password) {
      throw new Error('CredentialManager requires options.server.password')
    }
    return password
  }
}
