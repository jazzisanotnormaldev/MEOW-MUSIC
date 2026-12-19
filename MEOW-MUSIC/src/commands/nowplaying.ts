import { Cooldown } from '@slipher/cooldown'
import { Command, type CommandContext, Declare, Middlewares } from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import {
  createNowPlayingContainer,
  getNextTrack,
  getQueueDuration
} from '../shared/nowPlaying.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

@Cooldown.user(1000 * 60, { uses: 2 })
@Declare({
  name: 'nowplaying',
  description: 'Displays the currently playing song.'
})
@Middlewares(['cooldown', 'checkPlayer'])
export default class nowplayngcmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const { client } = ctx
      const lang = getContextLanguage(ctx)
      const t = ctx.t.get(lang)

      const guildId = ctx.guildId
      if (!guildId) return

      const player = client.aqua.players.get(guildId)
      if (!player) return

      const track = player.current

      if (!track) {
        await ctx.editOrReply({
          content: t?.player?.noTrack || '❌ There is no music playing.'
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      const artworkUrl =
        track?.info?.artworkUrl ||
        client?.me?.avatarURL?.({ extension: 'webp' }) ||
        ''
      const next = getNextTrack(player.queue)

      const embed = createNowPlayingContainer({
        position: player.position,
        volume: player.volume,
        loop: player.loop,
        queueLength: player.queue?.size ?? player.queue?.length ?? 0,
        queueDuration: getQueueDuration(player.queue),
        title: track.title,
        uri: track.uri,
        length: track.length,
        artist: track.info?.author ?? track.author,
        requesterName:
          (track.requester as { username?: string } | undefined)?.username ||
          'Unknown',
        artworkUrl,
        paused: player.paused === true,
        autoplay: player.isAutoplayEnabled === true,
        nextTitle: next?.info?.title ?? next?.title,
        nextUri: next?.info?.uri ?? next?.uri,
        nextArtist: next?.info?.author ?? next?.author
      })
      await ctx.editOrReply({
        components: [embed],
        flags: 64 | 4096 | 32768
      })
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
    }
  }
}
