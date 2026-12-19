import {
  ChannelType,
  Command,
  type CommandContext,
  createChannelOption,
  Declare,
  Embed,
  Middlewares,
  Options
} from 'seyfert'
import { refresh247Cache } from '../events/voiceStateUpdate.ts'
import { resolvePlayerWithRetry } from '../middlewares/internals.ts'
import { EMBED_COLOR } from '../shared/constants.ts'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { moveNowPlayingCard } from '../shared/nowPlaying.ts'
import { isSuperuser } from '../shared/permissions.ts'
import { getPlayerVoiceChannelId } from '../shared/playback.ts'
import { isSupportedVoiceChannelType } from '../shared/voiceLifecycle.ts'
import {
  isTwentyFourSevenEnabled,
  updateGuildSettingsSync
} from '../utils/db_helper.ts'
import {
  getMemberVoiceState,
  safeDefer,
  scheduleResponseAutoDelete
} from '../utils/interactions.ts'
import {
  getKaraokeStageChannelId,
  moveKaraokeSession,
  noteKaraokeVoiceMove
} from './karaoke.ts'

const options = {
  channel: createChannelOption({
    description: 'Voice channel to move to (default: your current channel)',
    required: false,
    channel_types: [ChannelType.GuildVoice, ChannelType.GuildStageVoice]
  })
}

type MoveOptions = {
  channel?: { id: string; type?: number } | null
}

const reply = async (ctx: CommandContext, description: string) => {
  await ctx.editOrReply({
    embeds: [new Embed().setColor(EMBED_COLOR).setDescription(description)]
  })
  scheduleResponseAutoDelete(ctx)
}

const readCardChannelId = (player: {
  nowPlayingMessage?: unknown
  textChannel?: string | null
}): string | null => {
  const message = player.nowPlayingMessage as
    | { channelId?: string }
    | null
    | undefined
  const channelId = message?.channelId ?? player.textChannel ?? null
  return channelId ? String(channelId) : null
}

const list = (items: string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

const sentence = (text: string) =>
  text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : ''

@Declare({
  name: 'move',
  description: 'Move the player to another voice channel without stopping.'
})
@Options(options)
@Middlewares(['checkPlayer', 'checkVoice'])
export default class MoveCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const guildId = ctx.guildId
      if (!guildId) return
      if (!(await safeDefer(ctx))) return

      const { channel } = ctx.options as unknown as MoveOptions
      const player = await resolvePlayerWithRetry(ctx.client, guildId)
      if (!player || player.destroyed) {
        await reply(ctx, 'There is no active player to move.')
        return
      }

      const memberVoice = await getMemberVoiceState(ctx)
      const memberChannelId = memberVoice?.channelId ?? null
      const currentChannelId = getPlayerVoiceChannelId(player)
      const requestedChannelId = channel?.id ? String(channel.id) : null
      const targetChannelId = requestedChannelId ?? memberChannelId

      if (!targetChannelId) {
        await reply(
          ctx,
          'Join a voice channel first, or pass the channel to move to.'
        )
        return
      }

      if (
        requestedChannelId &&
        channel &&
        !isSupportedVoiceChannelType(Number(channel.type))
      ) {
        await reply(ctx, 'That is not a voice or stage channel.')
        return
      }

      if (targetChannelId === currentChannelId && player.connected) {
        await reply(ctx, `I am already connected to <#${targetChannelId}>.`)
        return
      }

      const userId =
        ctx.author?.id ??
        (ctx as { interaction?: { user?: { id?: string } } }).interaction?.user
          ?.id
      const authorized =
        isSuperuser(userId) ||
        (memberChannelId !== null &&
          (memberChannelId === currentChannelId ||
            memberChannelId === targetChannelId))

      if (!authorized) {
        await reply(
          ctx,
          currentChannelId
            ? `Join <#${currentChannelId}> or <#${targetChannelId}> to move the player.`
            : `Join <#${targetChannelId}> to move the player.`
        )
        return
      }

      if (typeof player.connect !== 'function') {
        await reply(ctx, 'The player cannot change voice channels right now.')
        return
      }

      noteKaraokeVoiceMove(guildId)

      try {
        await player.connect({
          guildId,
          voiceChannel: targetChannelId,
          deaf: player.deaf ?? true,
          mute: player.mute ?? false
        })
      } catch (error) {
        console.error('[move] Failed to change voice channel:', error)
        await reply(
          ctx,
          'I could not move to that channel. Check that I have **View Channel** and **Connect** permission there.'
        )
        return
      }

      try {
        if (isTwentyFourSevenEnabled(guildId)) {
          updateGuildSettingsSync(guildId, { voiceChannelId: targetChannelId })
          refresh247Cache()
        }
      } catch (error) {
        console.error('[move] Failed to persist the 24/7 voice channel:', error)
      }

      const sameChannel = targetChannelId === currentChannelId
      const cardChannelId = readCardChannelId(player)
      const cardFollows =
        !!currentChannelId && cardChannelId === currentChannelId

      let cardMoved = false
      if (!sameChannel && cardFollows) {
        cardMoved = await moveNowPlayingCard(
          player as unknown as Parameters<typeof moveNowPlayingCard>[0],
          ctx.client as unknown as Parameters<typeof moveNowPlayingCard>[1],
          targetChannelId
        ).catch(() => false)
      }

      const karaokeChannelId = getKaraokeStageChannelId(guildId)
      const karaokeFollows =
        !!currentChannelId && karaokeChannelId === currentChannelId
      const karaoke =
        !sameChannel && karaokeFollows
          ? await moveKaraokeSession(
              guildId,
              targetChannelId,
              ctx.client as unknown as Parameters<typeof moveKaraokeSession>[2]
            ).catch(() => 'cannot-move' as const)
          : null

      const movedParts: string[] = []
      if (cardMoved) movedParts.push('the player card')
      if (karaoke === 'moved') movedParts.push('karaoke')

      const stayedParts: string[] = []
      if (cardFollows && !cardMoved) stayedParts.push('the player card')
      if (karaoke === 'cannot-move') stayedParts.push('karaoke')

      const follow: string[] = []
      if (movedParts.length) {
        follow.push(`${list(movedParts)} moved with it.`)
      }
      if (stayedParts.length) {
        follow.push(`${list(stayedParts)} stayed in the old channel.`)
      }

      const detail = sameChannel
        ? `Reconnected to <#${targetChannelId}>.`
        : `Moved to <#${targetChannelId}>.`
      const unchanged = follow.length
        ? 'Queue and playback position are unchanged.'
        : 'Queue, playback position, and karaoke are unchanged.'

      await reply(ctx, [detail, ...follow.map(sentence), unchanged].join(' '))
    } catch (error) {
      if (isExpiredInteraction(error)) return
      console.error('[move] command error:', error)
      try {
        await reply(ctx, 'An error occurred while moving the player.')
      } catch {}
    }
  }
}
