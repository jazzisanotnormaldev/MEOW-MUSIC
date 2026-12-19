import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { skipMessageFor, skipTrack } from '../shared/skipTrack.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { safeDefer, scheduleResponseAutoDelete } from '../utils/interactions.ts'

@Declare({
  name: 'skip',
  description: 'skip the music'
})
@Middlewares(['checkPlayer', 'checkVoice', 'checkTrack'])
export default class skipCmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const { client } = ctx
      const t = ctx.t.get(getContextLanguage(ctx))

      const player = client.aqua.players.get(ctx.guildId as string)
      if (!player) {
        await ctx.editOrReply({
          embeds: [
            new Embed().setDescription(t.player?.queueEmpty).setColor(0x100e09)
          ]
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      if (!(await safeDefer(ctx))) return
      const outcome = await skipTrack(player)

      const description = skipMessageFor(
        outcome,
        t.player as Record<string, string | undefined>
      )

      await ctx.editOrReply({
        embeds: [new Embed().setDescription(description).setColor(0x100e09)]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
