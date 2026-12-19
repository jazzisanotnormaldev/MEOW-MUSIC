import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { suppressAutoResume } from '../shared/playbackIntent.ts'
import { markPlaybackStopped } from '../shared/playbackPersistence.ts'
import { clearRadioSeedSession } from '../shared/smartRadio.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'
import { cleanupKaraokeSession } from './karaoke.ts'

@Declare({
  name: 'destroy',
  description: 'destroy the music'
})
@Middlewares(['checkPlayer', 'checkVoice'])
export default class destroycmd extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const { client } = ctx
      const lang = getContextLanguage(ctx)
      const t = ctx.t.get(lang)

      const guildId = ctx.guildId
      if (!guildId) return

      const player = client.aqua.players.get(guildId)
      if (!player) return

      suppressAutoResume(guildId, 120_000)
      clearRadioSeedSession(guildId)
      markPlaybackStopped(guildId)
      player.destroy()
      await cleanupKaraokeSession(guildId, 'stopped')

      await ctx.editOrReply({
        embeds: [
          new Embed()
            .setDescription(t.player?.destroyed || 'Destroyed the music')
            .setColor(0x100e09)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
