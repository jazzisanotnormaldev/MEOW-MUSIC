
export const BACKOFF_MAX_STEPS = 6

type Entry = { attempts: number; nextAt: number }

const entries = new Map<string, Entry>()

export const shouldAttempt = (key: string, now: number): boolean => {
  const entry = entries.get(key)
  return !entry || now >= entry.nextAt
}

export const noteFailure = (
  key: string,
  now: number,
  baseIntervalMs: number
): { attempts: number; delayMs: number } => {
  const attempts = (entries.get(key)?.attempts ?? 0) + 1
  const steps = Math.min(attempts, BACKOFF_MAX_STEPS)
  const delayMs = baseIntervalMs * 2 ** steps
  entries.set(key, { attempts, nextAt: now + delayMs })
  return { attempts, delayMs }
}

export const clearBackoff = (key: string): void => {
  entries.delete(key)
}

export const resetAllBackoff = (): void => {
  entries.clear()
}
