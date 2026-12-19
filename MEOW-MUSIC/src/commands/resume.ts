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
  name: 'resume',
  description: 'resume the music'
})

@Middlewares(['checkPlayer', 'checkVoice', 'checkTrack'])
export default class resumecmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const t = ctx.t.get(getContextLanguage(ctx))
      const { client } = ctx

      const player = client.aqua.players.get(String(ctx.guildId))
      if (!player) return

      if (!player.paused) {
        await ctx.editOrReply({
          embeds: [
            new Embed()
              .setDescription(t.player?.alreadyResumed)
              .setColor(0x100e09)
          ]
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      player.pause(false)

      await ctx.editOrReply({
        embeds: [
          new Embed().setDescription(t.player?.resumed).setColor(0x100e09)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
