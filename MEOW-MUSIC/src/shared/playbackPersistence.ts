import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'


export const PLAYBACK_SAVE_PATH = join(process.cwd(), 'AquaPlayers.jsonl')

export const PLAYBACK_SUPPRESS_PATH = join(
  process.cwd(),
  'db',
  'playbackSuppressed.json'
)

export const PLAYBACK_SAVE_INTERVAL_MS = 15_000

export const PLAYBACK_SAVE_QUEUE_LIMIT = 50

export type PersistablePlayer = {
  guildId?: string
  textChannel?: string | null
  _lastTextChannel?: string | null
  nowPlayingMessage?: unknown
}

export type PersistenceAqua = {
  players?:
    | Map<string, PersistablePlayer>
    | { values: () => Iterable<PersistablePlayer> }
    | undefined
  client?: {
    cache?: {
      guilds?: { get?: (guildId: string) => unknown }
    }
  }
  savePlayer?: (filePath?: string) => Promise<void>
  loadPlayers?: (filePath?: string) => Promise<void>
}

type SavedEntry = {
  type?: string
  g?: string
  v?: string
  t?: string
  u?: string | null
  q?: string[] | null
}

export type PersistenceClient = {
  aqua: PersistenceAqua
}

let autoSaveTimer: NodeJS.Timeout | null = null
let saveChain: Promise<boolean> = Promise.resolve(true)
let restoreFinished = false
let resumeInFlight: Promise<number> | null = null
const stoppedGuilds = new Set<string>()
let suppressionLoaded = false

const playerList = (
  players: PersistenceAqua['players']
): PersistablePlayer[] => {
  if (!players) return []
  try {
    if (
      typeof (players as Map<string, PersistablePlayer>).values === 'function'
    ) {
      return [...(players as Map<string, PersistablePlayer>).values()]
    }
  } catch {}
  return []
}

export const backfillTextChannels = (
  aqua: PersistenceAqua | null | undefined
): number => {
  let filled = 0
  for (const player of playerList(aqua?.players)) {
    if (!player || player.textChannel) continue
    const card = player.nowPlayingMessage as
      | { channelId?: string }
      | null
      | undefined
    const channelId = card?.channelId ?? player._lastTextChannel
    if (!channelId) continue
    player.textChannel = String(channelId)
    filled += 1
  }
  return filled
}

export const clearStaleSaveLock = async (
  filePath: string = PLAYBACK_SAVE_PATH
): Promise<boolean> => {
  let cleared = false
  for (const path of [`${filePath}.lock`, `${filePath}.tmp`]) {
    try {
      await rm(path, { force: true })
      cleared = true
    } catch {}
  }
  return cleared
}

export const loadPlaybackSuppression = async (): Promise<number> => {
  if (suppressionLoaded) return stoppedGuilds.size
  suppressionLoaded = true
  try {
    const raw = await readFile(PLAYBACK_SUPPRESS_PATH, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id) stoppedGuilds.add(id)
      }
    }
  } catch {}
  return stoppedGuilds.size
}

const persistSuppression = async (): Promise<void> => {
  try {
    await mkdir(dirname(PLAYBACK_SUPPRESS_PATH), { recursive: true })
    await writeFile(
      PLAYBACK_SUPPRESS_PATH,
      JSON.stringify([...stoppedGuilds]),
      'utf8'
    )
  } catch {}
}

export const markPlaybackStopped = (
  guildId: string | null | undefined
): void => {
  if (!guildId) return
  stoppedGuilds.add(String(guildId))
  void persistSuppression()
}

export const clearPlaybackStopped = (
  guildId: string | null | undefined
): void => {
  if (!guildId) return
  if (!stoppedGuilds.delete(String(guildId))) return
  void persistSuppression()
}

export const isPlaybackStopped = (
  guildId: string | null | undefined
): boolean => Boolean(guildId) && stoppedGuilds.has(String(guildId))

const filterStoppedGuildsFromSave = async (
  filePath: string = PLAYBACK_SAVE_PATH
): Promise<number> => {
  if (stoppedGuilds.size === 0) return 0
  let raw = ''
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return 0
  }

  let removed = 0
  const kept: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as { type?: string; g?: string }
      if (entry?.type === 'node_sessions') {
        kept.push(line)
        continue
      }
      if (entry?.g != null && stoppedGuilds.has(String(entry.g))) {
        removed += 1
        continue
      }
      kept.push(line)
    } catch {
      kept.push(line)
    }
  }

  if (removed === 0) return 0

  const tempPath = `${filePath}.filter.tmp`
  try {
    await writeFile(tempPath, kept.length ? `${kept.join('\n')}\n` : '', 'utf8')
    await rename(tempPath, filePath)
  } catch {
    await rm(tempPath, { force: true }).catch(() => {})
  }
  return removed
}

const readResumableEntries = async (
  filePath: string
): Promise<Map<string, SavedEntry>> => {
  const entries = new Map<string, SavedEntry>()
  let raw = ''
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return entries
  }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as SavedEntry
      if (entry?.type === 'node_sessions' || entry?.g == null) continue
      if (!entry.u && !(entry.q?.length ?? 0)) continue
      entries.set(String(entry.g), entry)
    } catch {}
  }
  return entries
}

const guildStillKnown = async (
  aqua: PersistenceAqua | null | undefined,
  guildId: string
): Promise<boolean> => {
  if (playerList(aqua?.players).some((p) => String(p?.guildId) === guildId))
    return true
  try {
    const guild = await aqua?.client?.cache?.guilds?.get?.(guildId)
    return guild != null
  } catch {
    return false
  }
}

const preserveResumableEntries = async (
  aqua: PersistenceAqua | null | undefined,
  previous: Map<string, SavedEntry>,
  filePath: string = PLAYBACK_SAVE_PATH
): Promise<number> => {
  if (previous.size === 0) return 0

  let raw = ''
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return 0
  }

  const lines = raw.split(/\r?\n/).filter((line) => line.trim())
  const indexByGuild = new Map<string, number>()
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line) continue
    try {
      const entry = JSON.parse(line) as SavedEntry
      if (entry?.g != null) indexByGuild.set(String(entry.g), i)
    } catch {}
  }

  let preserved = 0
  for (const [guildId, saved] of previous) {
    if (stoppedGuilds.has(guildId) || !(await guildStillKnown(aqua, guildId)))
      continue

    const index = indexByGuild.get(guildId)
    if (index === undefined) {
      lines.push(JSON.stringify(saved))
      preserved += 1
      continue
    }

    let live: SavedEntry | null = null
    const current = lines[index]
    if (!current) continue
    try {
      live = JSON.parse(current) as SavedEntry
    } catch {}
    if (live?.u || (live?.q?.length ?? 0) > 0) continue

    const restored: SavedEntry & Record<string, unknown> = { ...saved }
    if (live?.v) restored.v = live.v
    if (live?.t) restored.t = live.t

    const replacement = JSON.stringify(restored)
    if (current === replacement) continue
    lines[index] = replacement
    preserved += 1
  }

  if (preserved === 0) return 0

  const tempPath = `${filePath}.merge.tmp`
  try {
    await writeFile(tempPath, `${lines.join('\n')}\n`, 'utf8')
    await rename(tempPath, filePath)
  } catch {
    await rm(tempPath, { force: true }).catch(() => {})
    return 0
  }
  return preserved
}

const runSave = async (aqua: PersistenceAqua | null | undefined) => {
  if (!aqua || typeof aqua.savePlayer !== 'function') return false
  await loadPlaybackSuppression()
  backfillTextChannels(aqua)
  const previous = await readResumableEntries(PLAYBACK_SAVE_PATH)
  await aqua.savePlayer(PLAYBACK_SAVE_PATH)
  await filterStoppedGuildsFromSave()
  await preserveResumableEntries(aqua, previous)
  return true
}

export const savePlaybackNow = (
  aqua: PersistenceAqua | null | undefined
): Promise<boolean> => {
  saveChain = saveChain.then(() => runSave(aqua)).catch(() => false)
  return saveChain
}

export const startPlaybackAutoSave = (
  aqua: PersistenceAqua | null | undefined,
  intervalMs = PLAYBACK_SAVE_INTERVAL_MS
): void => {
  if (autoSaveTimer) return
  autoSaveTimer = setInterval(() => {
    if (!restoreFinished) return
    void savePlaybackNow(aqua).catch(() => {})
  }, intervalMs)
  autoSaveTimer.unref?.()
}

export const stopPlaybackAutoSave = (): void => {
  if (!autoSaveTimer) return
  clearInterval(autoSaveTimer)
  autoSaveTimer = null
}

export const hasRestoreFinished = (): boolean => restoreFinished

const resumeSavedPlaybackOnce = async (
  aqua: PersistenceAqua | null | undefined,
  log?: (message: string) => void
): Promise<number> => {
  const finish = () => {
    restoreFinished = true
  }

  if (!aqua || typeof aqua.loadPlayers !== 'function') {
    finish()
    return 0
  }

  await loadPlaybackSuppression()
  await filterStoppedGuildsFromSave().catch(() => 0)

  const before = playerList(aqua.players).length
  try {
    await aqua.loadPlayers(PLAYBACK_SAVE_PATH)
  } catch (error) {
    log?.(
      `[Restore] Could not replay the saved session: ${
        error instanceof Error ? error.message : String(error)
      }. Will retry when the node connects.`
    )
    return 0
  }

  const after = playerList(aqua.players).length
  finish()
  const restored = Math.max(0, after - before)
  if (restored > 0) {
    log?.(
      `[Restore] Replayed ${restored} guild(s) from the last run: same track, same position.`
    )
  }
  return restored
}

export const resumeSavedPlayback = (
  aqua: PersistenceAqua | null | undefined,
  log?: (message: string) => void
): Promise<number> => {
  if (resumeInFlight) return resumeInFlight
  resumeInFlight = resumeSavedPlaybackOnce(aqua, log).finally(() => {
    resumeInFlight = null
  })
  return resumeInFlight
}

export const resetPlaybackPersistenceForTests = (): void => {
  stopPlaybackAutoSave()
  restoreFinished = false
  resumeInFlight = null
  saveChain = Promise.resolve(true)
  stoppedGuilds.clear()
  suppressionLoaded = false
}
