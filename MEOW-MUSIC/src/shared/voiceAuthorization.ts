import { isSuperuser } from './permissions.ts'

export type VoiceAuthorizationInput = {
  guildId?: string | null
  memberChannelId?: string | null
  playerChannelId?: string | null
  hasPlayer: boolean
  requirePlayer?: boolean
  playerDestroyed?: boolean
  requesterOnly?: boolean
  requireSameChannel?: boolean
  memberId?: string | null
  requesterId?: string | null
}

export type VoiceAuthorizationResult =
  | { ok: true }
  | {
      ok: false
      reason:
        | 'guild'
        | 'member-channel'
        | 'player'
        | 'player-channel'
        | 'requester'
    }

export const authorizeVoiceControl = ({
  guildId,
  memberChannelId,
  playerChannelId,
  hasPlayer,
  requirePlayer = false,
  playerDestroyed = false,
  requesterOnly = false,
  requireSameChannel = true,
  memberId,
  requesterId
}: VoiceAuthorizationInput): VoiceAuthorizationResult => {
  if (!guildId) return { ok: false, reason: 'guild' }

  if (isSuperuser(memberId)) {
    if (requirePlayer && (!hasPlayer || playerDestroyed)) {
      return { ok: false, reason: 'player' }
    }
    return { ok: true }
  }

  if (!memberChannelId) return { ok: false, reason: 'member-channel' }
  if (requirePlayer && (!hasPlayer || playerDestroyed)) {
    return { ok: false, reason: 'player' }
  }

  if (hasPlayer && requireSameChannel) {
    if (!playerChannelId || memberChannelId !== playerChannelId) {
      return { ok: false, reason: 'player-channel' }
    }
  }

  if (
    requesterOnly &&
    (!memberId || !requesterId || memberId !== requesterId)
  ) {
    return { ok: false, reason: 'requester' }
  }

  return { ok: true }
}
