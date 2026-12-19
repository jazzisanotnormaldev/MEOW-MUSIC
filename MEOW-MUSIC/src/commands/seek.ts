import {
  Command,
  type CommandContext,
  createIntegerOption,
  Declare,
  Embed,
  Middlewares,
  Options
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { clampSeekTarget } from '../shared/playerControls.ts'
import { formatDuration, parseSeekPosition } from '../shared/utils.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

const EMBED_COLOR = 0x100e09

const options = {
  mins: createIntegerOption({
    description: 'Minutes to seek to',
    required: true,
    min_value: 0
  }),
  secs: createIntegerOption({
    description: 'Extra seconds (0–59)',
    required: false,
    min_value: 0,
    max_value: 59
  })
}

@Options(options)

@Declare({
  name: 'seek',
  description: 'Seek to a specific position in the song'
})
@Middlewares(['checkPlayer', 'checkVoice', 'checkTrack'])
export default class Seek extends Command {
  public override async run(ctx: CommandContext) {
    try {
      const t = ctx.t.get(getContextLanguage(ctx))
      const { client } = ctx

      const guildId = ctx.guildId
      if (!guildId) return

      const player = client.aqua.players.get(guildId)
      if (!player) return

      const { mins, secs } = ctx.options as {
        mins: number
        secs?: number | null
      }
      const requested = parseSeekPosition(mins, secs ?? undefined)
      if (requested === null) {
        await ctx.editOrReply({
          embeds: [
            new Embed()
              .setColor(EMBED_COLOR)
              .setDescription(
                '❌ Could not read that position. Use **mins** (required) and **secs** (optional) — `/seek mins:2 secs:20` is 2:20.'
              )
          ]
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      const target = clampSeekTarget(
        player as unknown as Parameters<typeof clampSeekTarget>[0],
        requested
      )
      player.seek(target)

      const clamped = target !== requested
      await ctx.editOrReply({
        embeds: [
          new Embed()
            .setDescription(
              `${t.player.seeked} — **${formatDuration(target)}**${
                clamped ? ' (clamped to the end of the track)' : ''
              }`
            )
            .setColor(EMBED_COLOR)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
