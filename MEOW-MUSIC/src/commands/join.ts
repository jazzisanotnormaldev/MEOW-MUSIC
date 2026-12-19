import {
  Command,
  type CommandContext,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { ensurePlayerForVoice } from '../shared/playback.ts'
import {
  isInteractionExpired,
  safeDefer,
  scheduleResponseAutoDelete
} from '../utils/interactions.ts'

@Declare({
  name: 'join',
  description: 'Join your current voice channel.'
})
@Middlewares(['checkVoice'])
export default class JoinCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    if (!(await safeDefer(ctx))) return

    try {
      const player = await ensurePlayerForVoice(ctx, ctx.channelId)
      if (!player) {
        await ctx.editOrReply({
          embeds: [
            new Embed()
              .setColor(0x100e09)
              .setDescription('Join a voice channel first.')
          ]
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      await ctx.editOrReply({
        embeds: [
          new Embed()
            .setColor(0x100e09)
            .setDescription(`Connected to <#${player.voiceChannel}>.`)
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (err) {
      if (isInteractionExpired(err)) return
      console.error('join command error:', err)
    }
  }
}
