import { createMiddleware, Embed } from 'seyfert'
import { getInviteUrl } from '../shared/constants.ts'
import { isSuperuser } from '../shared/permissions.ts'
import { getPlayerVoiceChannelId } from '../shared/playback.ts'
import { resolvePlayerForGuild } from '../shared/player.ts'
import { authorizeVoiceControl } from '../shared/voiceAuthorization.ts'
import {
  getMemberVoiceState,
  isInteractionExpired,
  scheduleResponseAutoDelete
} from '../utils/interactions.ts'

export const resolvePlayerWithRetry = async (
  client: unknown,
  guildId: string | null | undefined
) => {
  if (!guildId) return undefined
  return resolvePlayerForGuild(
    client as Parameters<typeof resolvePlayerForGuild>[0],
    guildId
  )
}

const VOICE_JOIN_COMMANDS = new Set([
  'play',
  'play-file',
  'tts',
  'search',
  'playlists play',
  'join',
  'move'
])

const replyVoiceError = async (
  context: {
    editOrReply: (payload: { embeds: Embed[] }) => Promise<unknown>
  },
  description: string
) => {
  try {
    await context.editOrReply({
      embeds: [new Embed().setColor(0x100e09).setDescription(description)]
    })
    scheduleResponseAutoDelete(context)
  } catch (err) {
    if (!isInteractionExpired(err)) throw err
  }
}

const isBotInGuild = async (
  client: {
    botId?: string
    me?: { id?: string }
    cache?: {
      guilds?: { raw?: (guildId: string) => unknown }
      members?: { raw?: (memberId: string, guildId: string) => unknown }
    }
    members?: {
      fetch?: (
        guildId: string,
        memberId: string,
        force?: boolean
      ) => Promise<unknown>
    }
  },
  guildId: string,
  timeoutMs = 2_500
): Promise<boolean | null> => {
  const botId = client.botId || client.me?.id
  if (!botId) return null
  if (client.cache?.members?.raw?.(botId, guildId)) return true
  if (client.cache?.guilds?.raw?.(guildId)) return true

  const fetchMember = client.members?.fetch
  if (typeof fetchMember !== 'function') return null

  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      fetchMember(guildId, botId, true)
        .then(() => true)
        .catch((err: unknown) => {
          const error = err as {
            code?: unknown
            metadata?: { response?: { code?: unknown } }
          }
          const code = Number(error?.code ?? error?.metadata?.response?.code)
          return code === 10004 || code === 10007 ? false : null
        }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
        timer.unref?.()
      })
    ])
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export const checkPlayer = createMiddleware<void>(
  async ({ context, stop, next }) => {
    if (!context.inGuild()) return next()

    const { client } = context

    const player = await resolvePlayerWithRetry(client, context.guildId)

    if (!player) {
      try {
        await context.editOrReply({
          embeds: [
            new Embed()
              .setColor(0x100e09)
              .setDescription(
                `**[❌ | No active \`player\` found.](${getInviteUrl()})**`
              )
          ]
        })
        scheduleResponseAutoDelete(context)
      } catch (err) {
        if (!isInteractionExpired(err)) throw err
      }
      return stop()
    }

    next()
  }
)

export const checkVoice = createMiddleware<void>(
  async ({ context, stop, next }) => {
    if (!context.inGuild()) {
      await replyVoiceError(context, 'This command only works inside a server.')
      return stop()
    }

    const userId =
      (context as { author?: { id?: string } }).author?.id ??
      (context as { interaction?: { user?: { id?: string } } }).interaction
        ?.user?.id

    if (isSuperuser(userId)) return next()

    const guildId = context.guildId
    const botInGuild = await isBotInGuild(
      context.client as unknown as Parameters<typeof isBotInGuild>[0],
      guildId
    )
    if (botInGuild === false) {
      await replyVoiceError(
        context,
        `I am not a member of this server yet. [Invite me with the \`bot\` scope](${getInviteUrl()}) and try again.`
      )
      return stop()
    }

    const player = context.client.aqua.players.get(guildId)
    const memberVoice = await getMemberVoiceState(context)
    const fullCommandName = (context as { fullCommandName?: string })
      .fullCommandName
    const isJoinCommand = VOICE_JOIN_COMMANDS.has(String(fullCommandName || ''))

    const authorization = authorizeVoiceControl({
      guildId,
      memberChannelId: memberVoice?.channelId ?? null,
      playerChannelId: player ? getPlayerVoiceChannelId(player) : null,
      hasPlayer: Boolean(player),
      requireSameChannel: !isJoinCommand
    })

    if (authorization.ok) return next()

    if (authorization.reason === 'member-channel') {
      await replyVoiceError(
        context,
        'You must be connected to a voice channel first.'
      )
      return stop()
    }

    if (authorization.reason === 'player-channel') {
      const playerChannelId = player ? getPlayerVoiceChannelId(player) : null
      await replyVoiceError(
        context,
        playerChannelId
          ? `I am already connected to <#${playerChannelId}>. Join that channel, or use \`/join\` to move me.`
          : 'Join the same voice channel as the bot.'
      )
      return stop()
    }

    await replyVoiceError(
      context,
      'I could not verify your voice state. Make sure I can **View Channel** and **Connect** to your voice channel.'
    )
    return stop()
  }
)

export const checkTrack = createMiddleware<void>(
  async ({ context, stop, next }) => {
    if (!context.inGuild()) return next()

    const { client } = context

    const player = (await resolvePlayerWithRetry(client, context.guildId)) as
      | { current?: unknown }
      | undefined

    if (!player?.current) {
      try {
        await context.editOrReply({
          embeds: [
            new Embed()
              .setColor(0x100e09)
              .setDescription(
                `**[❌ | No active \`track\` found.](${getInviteUrl()})**`
              )
          ]
        })
        scheduleResponseAutoDelete(context)
      } catch (err) {
        if (!isInteractionExpired(err)) throw err
      }
      return stop()
    }

    next()
  }
)
