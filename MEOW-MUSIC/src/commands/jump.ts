import {
  Command,
  type CommandContext,
  createIntegerOption,
  createStringOption,
  Declare,
  Middlewares,
  Options
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import {
  clearAutoplaySuppression,
  suppressAutoResume
} from '../shared/playbackIntent.ts'
import {
  createQueueAutocomplete,
  type JumpablePlayer,
  performQueueJump,
  queueItems,
  resolveJumpTarget
} from '../shared/queueJump.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

type JumpTextLike = {
  jump?: {
    noSongsInQueue?: string
    specifyPositionOrName?: string
  }
  player?: {
    invalidPosition?: string
    jumpedTo?: string
    jumpedToSong?: string
    songNotFound?: string
    alreadyPlaying?: string
  }
}

const fill = (
  template: string | undefined,
  fallback: string,
  values: Record<string, string>
) => {
  let text = template || fallback
  for (const [key, value] of Object.entries(values)) {
    text = text.replaceAll(`{${key}}`, value)
  }
  return text
}

const options = {
  name: createStringOption({
    description: 'The song to jump to',
    required: false,
    autocomplete: async (interaction) => {
      try {
        const player = interaction.client.aqua.players.get(
          interaction.guildId || ''
        ) as unknown as JumpablePlayer | undefined
        const focused = interaction.getInput?.() ?? ''
        return interaction.respond(
          createQueueAutocomplete(queueItems(player), focused, false)
        )
      } catch {
        return interaction.respond([])
      }
    }
  }),
  position: createIntegerOption({
    description: 'The song number to jump to',
    required: false,
    autocomplete: async (interaction) => {
      try {
        const player = interaction.client.aqua.players.get(
          interaction.guildId || ''
        ) as unknown as JumpablePlayer | undefined
        const focused = interaction.getInput?.() ?? ''
        return interaction.respond(
          createQueueAutocomplete(queueItems(player), focused, true)
        )
      } catch {
        return interaction.respond([])
      }
    }
  })
}

@Middlewares(['checkPlayer', 'checkVoice'])
@Options(options)
@Declare({
  name: 'jump',
  description: 'Jump to a specific position or song in the queue'
})
export default class JumpCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    const lang = getContextLanguage(ctx)
    const t = ctx.t.get(lang) as unknown as JumpTextLike
    const player = ctx.client.aqua.players.get(ctx.guildId || '') as
      | JumpablePlayer
      | undefined

    const { position, name } = ctx.options as {
      position?: number
      name?: string
    }

    try {
      const target = resolveJumpTarget(player, { position, name })

      switch (target.kind) {
        case 'empty':
          await ctx.editOrReply({
            content: t.jump?.noSongsInQueue || 'No songs in queue'
          })
          scheduleResponseAutoDelete(ctx)
          return

        case 'no-input':
          await ctx.editOrReply({
            content:
              t.jump?.specifyPositionOrName ||
              'Please specify either a position number or song name'
          })
          scheduleResponseAutoDelete(ctx)
          return

        case 'invalid-position':
          await ctx.editOrReply({
            content: fill(
              t.player?.invalidPosition,
              'Position must be between 1 and {max}.',
              { max: String(target.max) }
            )
          })
          scheduleResponseAutoDelete(ctx)
          return

        case 'not-found':
          await ctx.editOrReply({
            content: fill(
              t.player?.songNotFound,
              'Couldn\'t find "{title}" in the queue.',
              { title: target.name }
            )
          })
          scheduleResponseAutoDelete(ctx)
          return

        case 'already-playing':
          await ctx.editOrReply({
            content: fill(
              t.player?.alreadyPlaying,
              '"{title}" is already playing.',
              { title: target.name }
            )
          })
          scheduleResponseAutoDelete(ctx)
          return

        case 'jump': {
          if (!player || !(await performQueueJump(player, target.index))) {
            await ctx.editOrReply({
              content:
                '⏳ NodeLink is not responding — playback will resume automatically.'
            })
            scheduleResponseAutoDelete(ctx)
            return
          }

          const guildId = ctx.guildId
          clearAutoplaySuppression(guildId)
          suppressAutoResume(guildId, 5_000)

          await ctx.editOrReply({
            content: target.title
              ? fill(t.player?.jumpedToSong, 'Jumped to song "{title}".', {
                  title: target.title
                })
              : fill(t.player?.jumpedTo, 'Jumped to song {position}.', {
                  position: String(target.position)
                })
          })
          scheduleResponseAutoDelete(ctx)
          return
        }
      }
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return

      console.error('Jump command error:', error)
      await ctx
        .editOrReply({
          content: 'An error occurred while jumping to the song'
        })
        .catch(() => {})
      scheduleResponseAutoDelete(ctx)
    }
  }
}
