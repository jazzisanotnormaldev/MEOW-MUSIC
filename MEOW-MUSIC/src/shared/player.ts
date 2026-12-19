import { isAutoplayEnabled } from '../utils/db_helper.ts'
import type { AquaClientLike, PlayerLike } from './helperTypes.ts'
import { isAutoplaySuppressed } from './playbackIntent.ts'
import { applyTransitionConfig } from './transitionFade.ts'
import { withTimeout } from './utils.ts'

const DEFAULT_PLAYER_CONNECTION_OPTIONS = Object.freeze({
  deaf: true,
  defaultVolume: 100
})

const AQUA_INIT_TIMEOUT_MS = 35_000

type AquaInitLike = {
  initiated?: boolean
  leastUsedNodes?: unknown[]
  init?: (clientId: string) => Promise<unknown>
}

let aquaInitPromise: Promise<boolean> | null = null

const isAquaReady = (aqua: AquaInitLike): boolean =>
  aqua.initiated === true &&
  Array.isArray(aqua.leastUsedNodes) &&
  aqua.leastUsedNodes.length > 0

export const ensureAquaInitialized = async (
  client: AquaClientLike,
  timeoutMs = AQUA_INIT_TIMEOUT_MS
): Promise<boolean> => {
  const aqua = client.aqua as unknown as AquaInitLike
  if (isAquaReady(aqua)) return true
  if (aqua.initiated === true) return true
  if (aquaInitPromise) return aquaInitPromise
  if (typeof aqua.init !== 'function') return false

  const clientId =
    (client as unknown as { botId?: string }).botId ?? process.env.id
  if (!clientId) return false

  aquaInitPromise = (async () => {
    try {
      await withTimeout(
        Promise.resolve(aqua.init?.(clientId)),
        timeoutMs,
        'Aqua initialize'
      )
    } catch (error) {
      console.error(
        '[Aqua] Initialization failed:',
        error instanceof Error ? error.message : error
      )
    } finally {
      aquaInitPromise = null
    }
    return aqua.initiated === true || isAquaReady(aqua)
  })()

  return aquaInitPromise
}

type PlayerConnectionOptions = {
  guildId: string
  voiceChannel: string
  textChannel?: string | null
}

const knownPlayers = new Map<string, PlayerLike>()

export const rememberPlayer = (
  guildId: string | null | undefined,
  player: PlayerLike | null | undefined
): void => {
  if (!guildId || !player) return
  knownPlayers.set(String(guildId), player)
}

export const recallPlayer = (
  guildId: string | null | undefined
): PlayerLike | undefined => {
  if (!guildId) return undefined
  const player = knownPlayers.get(String(guildId))
  if (player && !player.destroyed) return player
  if (player) knownPlayers.delete(String(guildId))
  return undefined
}

export const forgetPlayer = (guildId: string | null | undefined): void => {
  if (!guildId) return
  knownPlayers.delete(String(guildId))
}

export const resolvePlayerForGuild = async (
  client: AquaClientLike,
  guildId: string | null | undefined,
  attempts = 5,
  delayMs = 200
): Promise<PlayerLike | undefined> => {
  if (!guildId) return undefined
  const id = String(guildId)

  const readAqua = (): PlayerLike | undefined => {
    try {
      const get = (client.aqua?.players as { get?: unknown } | undefined)?.get
      if (typeof get !== 'function') return undefined
      return (get as (key: string) => PlayerLike | undefined).call(
        client.aqua.players,
        id
      )
    } catch {
      return undefined
    }
  }

  const first = readAqua()
  if (first && !first.destroyed) {
    rememberPlayer(id, first)
    return first
  }

  const recalled = recallPlayer(id)
  if (recalled) return recalled

  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    const player = readAqua()
    if (player && !player.destroyed) {
      rememberPlayer(id, player)
      return player
    }
  }

  return recallPlayer(id)
}

export const getGuildPlayer = (
  client: {
    aqua: { players: { get?: (id: string) => PlayerLike | undefined } }
  },
  guildId: string | null | undefined
): PlayerLike | undefined => {
  if (!guildId) return undefined
  return client.aqua.players.get?.(guildId)
}

export const createPlayerConnection = (
  client: AquaClientLike,
  { guildId, voiceChannel, textChannel }: PlayerConnectionOptions
) => {
  const aqua = client.aqua as {
    createConnection?: (options: {
      guildId: string
      voiceChannel: string
      deaf: boolean
      defaultVolume: number
      textChannel?: string
    }) => PlayerLike
  }

  if (typeof aqua.createConnection !== 'function') return undefined

  const player = aqua.createConnection({
    guildId,
    voiceChannel,
    ...DEFAULT_PLAYER_CONNECTION_OPTIONS,
    ...(textChannel ? { textChannel } : {})
  })

  try {
    const enabled = isAutoplaySuppressed(guildId)
      ? false
      : isAutoplayEnabled(guildId)
    ;(
      player as PlayerLike & {
        setAutoplay?: (enabled: boolean) => unknown
      }
    )?.setAutoplay?.(enabled)
  } catch {}

  void applyTransitionConfig(player as unknown as Parameters<typeof applyTransitionConfig>[0]).catch(() => {})

  rememberPlayer(guildId, player)

  return player
}

export const ensurePlayerConnected = (
  client: AquaClientLike,
  options: PlayerConnectionOptions
): boolean => {
  const players = client.aqua.players as
    | { get?: (guildId: string) => PlayerLike | undefined }
    | undefined
  const existing =
    typeof players?.get === 'function'
      ? players.get(options.guildId)
      : undefined

  if (existing && !existing.destroyed) {
    const busy = existing.playing === true || Boolean(existing.current)
    const hasVoiceSession = Boolean(
      (existing as PlayerLike & { connection?: { sessionId?: string | null } })
        .connection?.sessionId
    )
    const liveVoice = existing.connected === true && hasVoiceSession
    const sameChannel =
      !options.voiceChannel || existing.voiceChannel === options.voiceChannel

    const shouldSendVoiceState = !liveVoice || (!busy && !sameChannel)

    if (shouldSendVoiceState) {
      try {
        existing.connect?.({
          guildId: options.guildId,
          voiceChannel: options.voiceChannel,
          deaf: existing.deaf ?? true,
          mute: existing.mute ?? false
        })
      } catch {}
    }
    return true
  }

  try {
    return Boolean(createPlayerConnection(client, options))
  } catch (error) {
    console.error(
      `[player] Failed to create player for ${options.guildId}:`,
      error instanceof Error ? error.message : error
    )
    return false
  }
}

export const getOrCreatePlayer = (
  client: AquaClientLike,
  options: PlayerConnectionOptions
) => {
  const players = client.aqua.players as
    | { get?: (guildId: string) => PlayerLike | undefined }
    | undefined
  const player =
    typeof players?.get === 'function'
      ? players.get(options.guildId)
      : undefined

  if (player?.guildId && String(player.guildId) !== String(options.guildId)) {
    console.error(
      `[Voice] guild mismatch: requested ${options.guildId}, player belongs to ${player.guildId}. Creating a new player.`
    )
    return createPlayerConnection(client, options)
  }

  if (player && !player.destroyed && player.queue) {
    rememberPlayer(options.guildId, player)

    const busy = player.playing === true || Boolean(player.current)
    if (
      !busy &&
      options.voiceChannel &&
      player.voiceChannel !== options.voiceChannel
    ) {
      player.connect?.({
        guildId: options.guildId,
        voiceChannel: options.voiceChannel,
        deaf: player.deaf ?? true,
        ...(options.textChannel ? { textChannel: options.textChannel } : {})
      })
    }

    if (options.textChannel && player.textChannel !== options.textChannel)
      player.textChannel = options.textChannel
    return player
  }

  return createPlayerConnection(client, options)
}
