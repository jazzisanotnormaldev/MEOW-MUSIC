export interface CredentialEntry<T = unknown> {
  value: T

  createdAt: number

  updatedAt: number

  expiresAt: number | null
}

export interface CredentialStorePayload {
  version: number

  savedAt: number

  entries: Record<string, CredentialEntry<unknown>>
}

export interface CredentialManagerStats {
  totalEntries: number

  expiredEntries: number

  lastLoadedAt?: number

  lastSavedAt?: number
}
