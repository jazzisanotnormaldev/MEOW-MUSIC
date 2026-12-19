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
import {
  applyTransitionConfig,
  normalizeTransitionSeconds,
  TRANSITION_MAX_SECONDS
} from '../shared/transitionFade.ts'
import { updateGuildSettingsSync } from '../utils/db_helper.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

const options = {
  seconds: createIntegerOption({
    description: `Fade length between songs (0 = off, max ${TRANSITION_MAX_SECONDS})`,
    max_value: TRANSITION_MAX_SECONDS,
    min_value: 0,
    required: true
  })
}

@Options(options)
@Declare({
  name: 'transition',
  description: 'Smooth fade between songs in this server (seconds, 0 = hard cut)'
})
@Middlewares(['checkPlayer'])
export default class Transition extends Command {
  public override async run(ctx: CommandContext) {
    try {
      const { seconds } = ctx.options as { seconds: number }
      const value = normalizeTransitionSeconds(seconds)
      const guildId = String(ctx.guildId)
      updateGuildSettingsSync(guildId, { transitionSeconds: value })

      const player = ctx.client.aqua.players.get(guildId)
      if (player) {
        await applyTransitionConfig(
          player as unknown as Parameters<typeof applyTransitionConfig>[0]
        ).catch(() => {})
      }

      await ctx.editOrReply({
        embeds: [
          new Embed()
            .setColor(0x100e09)
            .setDescription(
              value > 0
                ? `Smooth transition set to ${value}s: each song fades out at the end and the next fades in.`
                : 'Smooth transition disabled: songs cut over hard.'
            )
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
