import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import {
  clearAutoplaySuppression,
  suppressAutoResume
} from '../shared/playbackIntent.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'
@Declare({
  name: 'previous',
  description: 'Play the previous song'
})
@Middlewares(['checkPlayer', 'checkVoice'])
export default class previoiusCmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    const t = ctx.t.get(getContextLanguage(ctx))
    try {
      const { client } = ctx

      const guildId = ctx.guildId
      if (!guildId) return

      const player = client.aqua.players.get(guildId)
      if (!player) return

      if (player.current) player.queue.unshift(player.current)

      if (player.previous) {
        player.queue.unshift(player.previous)
      }
      clearAutoplaySuppression(guildId)
      suppressAutoResume(guildId, 5_000)
      player.stop()

      if (!player.playing && !player.paused && player.queue.size > 0) {
        player.play().catch(() => {})
      }

      await ctx.editOrReply({
        embeds: [
          new Embed()
            .setDescription(
              player.playing
                ? t.player.previousPlayed
                : t.player.previousAdded || 'Playing/added the previous track'
            )
            .setColor(0x100e09)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
