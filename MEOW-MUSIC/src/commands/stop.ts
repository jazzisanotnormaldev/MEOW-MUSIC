import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { stopPlayback } from '../shared/playbackIntent.ts'
import { markPlaybackStopped } from '../shared/playbackPersistence.ts'
import { clearRadioSeedSession } from '../shared/smartRadio.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'
import { cleanupKaraokeSession } from './karaoke.ts'

@Declare({
  name: 'stop',
  description: 'Stop the music player in the guild.'
})
@Middlewares(['checkPlayer', 'checkVoice', 'checkTrack'])
export default class skipCmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const { client } = ctx
      const t = ctx.t.get(getContextLanguage(ctx))
      const player = client.aqua.players.get(ctx.guildId as string)
      if (!player) return

      stopPlayback(player, ctx.guildId)
      clearRadioSeedSession(String(ctx.guildId))
      markPlaybackStopped(ctx.guildId)
      await cleanupKaraokeSession(ctx.guildId as string, 'stopped')

      await ctx.editOrReply({
        embeds: [
          new Embed().setDescription(t.player?.stopped).setColor(0x100e09)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
