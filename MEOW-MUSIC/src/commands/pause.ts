import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

@Declare({
  name: 'pause',
  description: 'pause the music'
})
@Middlewares(['checkPlayer', 'checkVoice', 'checkTrack'])
export default class pauseCmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const { client } = ctx
      const lang = getContextLanguage(ctx)
      const t = ctx.t.get(lang)

      const player = client.aqua.players.get(String(ctx.guildId))
      if (!player) return

      if (player.paused) {
        await ctx.editOrReply({
          embeds: [
            new Embed()
              .setDescription(t.player.alreadyPaused)
              .setColor(0x100e09)
          ]
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      player.pause(true)

      await ctx.editOrReply({
        embeds: [new Embed().setDescription(t.player.paused).setColor(0x100e09)]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
