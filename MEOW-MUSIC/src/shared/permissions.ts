const DEFAULT_SUPERUSER_IDS = ['997531889990639626', '869805596134739969']

const envSuperusers = String(process.env.SUPERUSER_IDS ?? '')
  .split(/[\s,]+/)
  .map((value) => value.trim())
  .filter(Boolean)

export const SUPERUSER_IDS = new Set([
  ...DEFAULT_SUPERUSER_IDS,
  ...envSuperusers
])

export const isSuperuser = (userId?: string | null): boolean =>
  Boolean(userId && SUPERUSER_IDS.has(String(userId)))
