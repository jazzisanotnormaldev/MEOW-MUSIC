
import { getDatabase } from '../utils/collections.ts'

export const NP_NOTIFY_DELETE_MS = 5_000

const SNOWFLAKE_RE = /^\d{17,20}$/

type NpNotifyDoc = {
  _id: string
  guildId: string
  userId: string
  enabled: boolean
  updatedAt: string
}

const prefsCol = () => getDatabase().collection<NpNotifyDoc>('npNotifyPrefs')

const docId = (guildId: string, userId: string) => `${guildId}:${userId}`

export const getNpNotifyEnabled = (
  guildId: string,
  userId: string
): boolean => {
  if (!guildId || !userId) return false
  try {
    const doc = prefsCol().findById(docId(guildId, userId))
    return doc ? doc.enabled !== false : true
  } catch {
    return true
  }
}

export const setNpNotifyEnabled = (
  guildId: string,
  userId: string,
  enabled: boolean
): boolean => {
  const doc: NpNotifyDoc = {
    _id: docId(guildId, userId),
    guildId,
    userId,
    enabled,
    updatedAt: new Date().toISOString()
  }
  try {
    const col = prefsCol()
    if (!col.update({ _id: doc._id }, doc)) col.insert(doc)
  } catch {}
  return enabled
}

export type NpNotifyDeps = {
  write: (args: {
    channelId: string
    content: string
    userId: string
  }) => Promise<{ id: string } | null>
  remove: (channelId: string, messageId: string) => Promise<unknown>
  deleteDelayMs?: number
}

const lastNotifiedByGuild = new Map<string, string>()

export type NpNotifyInput = {
  guildId: string
  channelId: string | null | undefined
  requesterId: string | null | undefined
  botUserId?: string | null
  title?: string | null
  trackKey: string
  resumed?: boolean
}

export const notifyNowPlayingRequester = async (
  input: NpNotifyInput,
  deps: NpNotifyDeps
): Promise<boolean> => {
  const { guildId, channelId, requesterId, trackKey } = input
  if (!guildId || !channelId || !trackKey || input.resumed) return false
  if (!requesterId || !SNOWFLAKE_RE.test(requesterId)) return false
  if (input.botUserId && requesterId === String(input.botUserId)) return false
  if (!getNpNotifyEnabled(guildId, requesterId)) return false

  const notifyKey = `${trackKey}:${requesterId}`
  if (lastNotifiedByGuild.get(guildId) === notifyKey) return false
  lastNotifiedByGuild.set(guildId, notifyKey)

  const title = (input.title ?? '').trim()
  const sent = await deps.write({
    channelId,
    content: title
      ? `<@${requesterId}> 🎵 Your song is playing: **${title}**`
      : `<@${requesterId}> 🎵 Your song is playing.`,
    userId: requesterId
  })
  if (!sent?.id) return false

  const timer = setTimeout(() => {
    void Promise.resolve(deps.remove(channelId, sent.id)).catch(() => {})
  }, deps.deleteDelayMs ?? NP_NOTIFY_DELETE_MS)
  timer.unref?.()
  return true
}
