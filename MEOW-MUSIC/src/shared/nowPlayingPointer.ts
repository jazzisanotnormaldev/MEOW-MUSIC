import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'


export type NowPlayingPointer = {
  messageId: string
  channelId: string
  at: number
}

export type PurgeClientLike = {
  messages?: {
    delete?: (messageId: string, channelId: string) => Promise<unknown>
  }
  channels?: {
    cache?: {
      get?: (id: string) => unknown
    }
  }
  aqua?: {
    players?: Map<string, { nowPlayingMessage?: unknown }>
  }
}

const STORE_PATH = join(process.cwd(), 'db', 'nowPlayingPointers.json')
const FLUSH_DELAY_MS = 500
const MAX_STALE_AGE_MS = 7 * 24 * 60 * 60 * 1000

const stale: Record<string, NowPlayingPointer> = {}
const live: Record<string, NowPlayingPointer> = {}
let loaded = false
let flushTimer: NodeJS.Timeout | null = null
let writing: Promise<void> | null = null

const isPointer = (value: unknown): value is NowPlayingPointer => {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<NowPlayingPointer>
  return (
    typeof entry.messageId === 'string' &&
    entry.messageId.length > 0 &&
    typeof entry.channelId === 'string' &&
    entry.channelId.length > 0 &&
    typeof entry.at === 'number'
  )
}

const scheduleFlush = () => {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushNowPlayingPointers().catch(() => {})
  }, FLUSH_DELAY_MS)
  flushTimer.unref?.()
}

export const loadNowPlayingPointers = async (): Promise<number> => {
  if (loaded) return Object.keys(stale).length
  loaded = true
  try {
    const raw = await readFile(STORE_PATH, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return 0
    const doc = parsed as Record<string, unknown>
    const sections: unknown[] = [doc.stale, doc.live]
    if (doc.stale === undefined && doc.live === undefined) sections.push(parsed)
    const now = Date.now()
    for (const section of sections) {
      if (!section || typeof section !== 'object') continue
      for (const [guildId, value] of Object.entries(
        section as Record<string, unknown>
      )) {
        if (!guildId || !isPointer(value)) continue
        if (now - value.at > MAX_STALE_AGE_MS) continue
        stale[guildId] = value
      }
    }
  } catch {
  }
  return Object.keys(stale).length
}

export const flushNowPlayingPointers = async (): Promise<void> => {
  if (writing) await writing.catch(() => {})
  const payload = JSON.stringify({ stale, live }, null, 2)
  const run = (async () => {
    try {
      await mkdir(dirname(STORE_PATH), { recursive: true })
      const tmp = `${STORE_PATH}.tmp`
      await writeFile(tmp, payload, 'utf8')
      await rename(tmp, STORE_PATH)
    } catch {
    }
  })()
  writing = run
  await run
  if (writing === run) writing = null
}

export const rememberNowPlayingPointer = (
  guildId: string | null | undefined,
  messageId: string | null | undefined,
  channelId: string | null | undefined
): void => {
  if (!guildId || !messageId || !channelId) return
  live[String(guildId)] = {
    messageId: String(messageId),
    channelId: String(channelId),
    at: Date.now()
  }
  void flushNowPlayingPointers().catch(() => {})
}

export const rememberedCardPointer = (
  guildId: string | null | undefined
): NowPlayingPointer | null => {
  if (!guildId) return null
  const key = String(guildId)
  return live[key] ?? stale[key] ?? null
}

export const rememberedCardChannel = (
  guildId: string | null | undefined
): string | null => rememberedCardPointer(guildId)?.channelId ?? null

export const forgetNowPlayingPointer = (
  guildId: string | null | undefined
): void => {
  if (!guildId) return
  const key = String(guildId)
  if (!(key in live) && !(key in stale)) return
  delete live[key]
  delete stale[key]
  scheduleFlush()
}

const isAlreadyGone = (error: unknown): boolean => {
  const source = error as
    | { code?: unknown; message?: unknown; rawError?: { code?: unknown } }
    | null
    | undefined
  const text = [
    typeof source?.code === 'string' ? source.code : '',
    typeof source?.message === 'string' ? source.message : '',
    typeof source?.code === 'number' ? String(source.code) : '',
    typeof source?.rawError?.code === 'number'
      ? String(source.rawError.code)
      : ''
  ].join(' ')
  return (
    text.includes('10008') ||
    text.includes('10003') ||
    /unknown message|unknown channel/i.test(text)
  )
}

const deleteCard = async (
  client: PurgeClientLike | null | undefined,
  pointer: NowPlayingPointer
): Promise<boolean> => {
  const { messageId, channelId } = pointer

  try {
    if (typeof client?.messages?.delete === 'function') {
      await client.messages.delete(messageId, channelId)
      return true
    }
  } catch (error) {
    if (isAlreadyGone(error)) return true
  }

  try {
    const channel = client?.channels?.cache?.get?.(channelId) as
      | { messages?: { delete?: (id: string) => Promise<unknown> } }
      | undefined
    if (typeof channel?.messages?.delete === 'function') {
      await channel.messages.delete(messageId)
      return true
    }
  } catch (error) {
    if (isAlreadyGone(error)) return true
  }

  return false
}

export const retireSupersededCard = async (
  client: PurgeClientLike | null | undefined,
  guildId: string | null | undefined,
  keepMessageId?: string | null
): Promise<string | null> => {
  if (!guildId) return null
  const key = String(guildId)
  const previous = live[key] ?? stale[key]
  if (!previous) return null
  if (keepMessageId && previous.messageId === String(keepMessageId)) return null

  const deleted = await deleteCard(client, previous)
  if (!deleted) return null

  delete live[key]
  delete stale[key]
  await flushNowPlayingPointers()
  return previous.messageId
}

export const purgeStaleNowPlayingMessages = async (
  client: PurgeClientLike | null | undefined
): Promise<{ purged: number; failed: number; kept: number }> => {
  const entries = Object.entries(stale)
  if (entries.length === 0) return { purged: 0, failed: 0, kept: 0 }

  const inUse = new Set<string>()
  const restoring = new Set<string>()
  const players = client?.aqua?.players
  if (players && typeof players.values === 'function') {
    for (const player of players.values()) {
      const id = (
        player?.nowPlayingMessage as { id?: string } | null | undefined
      )?.id
      if (id) inUse.add(String(id))

      const active = player as
        | {
            guildId?: string
            _resuming?: boolean
            current?: unknown
          }
        | null
        | undefined
      if (active?.guildId && (active._resuming || active.current)) {
        restoring.add(String(active.guildId))
      }
    }
  }

  let purged = 0
  let failed = 0
  let kept = 0

  for (const [guildId, pointer] of entries) {
    if (inUse.has(pointer.messageId) || restoring.has(guildId)) {
      live[guildId] = pointer
      delete stale[guildId]
      kept++
      continue
    }
    const deleted = await deleteCard(client, pointer)
    if (!deleted) {
      failed++
      continue
    }
    delete stale[guildId]
    purged++
  }

  await flushNowPlayingPointers()
  return { purged, failed, kept }
}
