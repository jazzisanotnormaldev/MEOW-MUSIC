import { getGuildSettings } from '../utils/db_helper.ts'

export const TRANSITION_MAX_SECONDS = 10

export const normalizeTransitionSeconds = (value: unknown): number => {
  const seconds = Number(value)
  if (!Number.isFinite(seconds)) return 0
  return Math.min(TRANSITION_MAX_SECONDS, Math.max(0, Math.round(seconds)))
}

export const getTransitionSeconds = (guildId: string): number => {
  try {
    return normalizeTransitionSeconds(
      getGuildSettings(guildId).transitionSeconds
    )
  } catch {
    return 0
  }
}

type FadeRest = {
  sessionId?: string | null
  makeRequest?: (
    method: string,
    endpoint: string,
    body?: unknown
  ) => Promise<unknown>
}

export type FadePlayer = {
  guildId?: string
  nodes?: { rest?: FadeRest }
}

export const setNodePaused = async (
  player: FadePlayer | null | undefined,
  paused: boolean
): Promise<boolean> => {
  const guildId = String(player?.guildId ?? '')
  const rest = player?.nodes?.rest
  if (!guildId || !rest?.sessionId || typeof rest.makeRequest !== 'function')
    return false
  await rest.makeRequest(
    'PATCH',
    `/v4/sessions/${rest.sessionId}/players/${guildId}`,
    { paused }
  )
  return true
}

export const applyTransitionConfig = async (
  player: FadePlayer | null | undefined
): Promise<boolean> => {
  const guildId = String(player?.guildId ?? '')
  const rest = player?.nodes?.rest
  if (!guildId || !rest?.sessionId || typeof rest.makeRequest !== 'function')
    return false

  const seconds = getTransitionSeconds(guildId)
  const duration = seconds * 1000

  await rest.makeRequest(
    'PATCH',
    `/v4/sessions/${rest.sessionId}/players/${guildId}`,
    {
      crossfade: {
        enabled: seconds > 0,
        duration,
        curve: 'sinusoidal',
        mode: 'preload',
        minBufferMs: 250,
        bufferMs: 0
      },
      fading: { enabled: false }
    }
  )
  return true
}
