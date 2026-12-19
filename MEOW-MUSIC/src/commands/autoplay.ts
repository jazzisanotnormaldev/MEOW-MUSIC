import { Command, type CommandContext, Declare, Embed } from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import { updateNowPlayingEmbed } from '../shared/nowPlaying.ts'
import {
  isAutoplayEnabled,
  updateGuildSettingsSync
} from '../utils/db_helper.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { safeDefer, scheduleResponseAutoDelete } from '../utils/interactions.ts'

@Declare({
  name: 'autoplay',
  description: 'Toggle autoplay'
})
export default class autoPlaycmd extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    const lang = getContextLanguage(ctx)
    const t = ctx.t.get(lang)
    const guildId = ctx.guildId

    if (!guildId) {
      await ctx
        .editOrReply({
          content: '❌ This command only works in a server.'
        })
        .catch(() => undefined)
      scheduleResponseAutoDelete(ctx)
      return
    }

    if (!(await safeDefer(ctx))) return

    try {
      const { client } = ctx
      let player = client.aqua.players.get(guildId)

      const currentState =
        player?.isAutoplayEnabled ?? isAutoplayEnabled(guildId)
      const newState = !currentState

      player?.setAutoplay?.(newState)
      updateGuildSettingsSync(guildId, { autoplayEnabled: newState })

      if (player) {
        await updateNowPlayingEmbed(
          player,
          client as unknown as Parameters<typeof updateNowPlayingEmbed>[1]
        )
        player = client.aqua.players.get(guildId) ?? player
      }

      const statusText = newState
        ? t?.player?.autoplayEnabled || 'Autoplay has been **enabled**'
        : t?.player?.autoplayDisabled || 'Autoplay has been **disabled**'

      const embed = new Embed()
        .setColor(0x100e09)
        .setTitle(t.commands?.autoplay?.name || 'Autoplay')
        .setDescription(statusText)
        .setFooter({ text: '🐈 MEOW MUSIC' })
        .setTimestamp()

      await ctx.editOrReply({ embeds: [embed] })
      scheduleResponseAutoDelete(ctx)
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
      console.error('[autoplay] failed:', error)
      await ctx
        .editOrReply({
          content: '❌ Failed to toggle autoplay. Please try again.'
        })
        .catch(() => undefined)
      scheduleResponseAutoDelete(ctx)
    }
  }
}
