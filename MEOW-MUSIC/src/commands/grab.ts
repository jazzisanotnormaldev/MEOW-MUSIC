import { Command, type CommandContext, Declare, Middlewares } from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import {
  createNowPlayingContainer,
  getNextTrack,
  getQueueDuration
} from '../shared/nowPlaying.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

@Declare({
  name: 'grab',
  description: 'Gives the current song and send to dms. (No VC needed)'
})
@Middlewares(['checkPlayer'])
export default class Grab extends Command {
  public override async run(ctx: CommandContext) {
    try {
      const { client } = ctx
      const lang = getContextLanguage(ctx)
      const t = ctx.t.get(lang)

      const guildId = ctx.guildId
      if (!guildId) return

      const player = client.aqua.players.get(guildId)

      if (!player?.current) {
        await ctx.write({
          content: t.player?.noTrack || 'No song is currently playing.'
        })
        scheduleResponseAutoDelete(ctx)
        return
      }

      const song = player.current

      const artworkUrl =
        song?.info?.artworkUrl ||
        // biome-ignore lint/suspicious/noExplicitAny: library requirement
        (client as any)?.me?.avatarURL?.({ extension: 'webp' }) ||
        ''

      const next = getNextTrack(player.queue)
      const trackUI = createNowPlayingContainer({
        position: player.position,
        volume: player.volume,
        loop: player.loop,
        queueLength: player.queue?.size ?? player.queue?.length ?? 0,
        queueDuration: getQueueDuration(player.queue),
        title: song.title,
        uri: song.uri,
        length: song.length,
        artist: song.info?.author ?? song.author,
        requesterName:
          (song.requester as { username?: string } | undefined)?.username ||
          'Unknown',
        artworkUrl,
        paused: player.paused === true,
        autoplay: player.isAutoplayEnabled === true,
        nextTitle: next?.info?.title ?? next?.title,
        nextUri: next?.info?.uri ?? next?.uri,
        nextArtist: next?.info?.author ?? next?.author
      })

      try {
        await ctx.author.write({ components: [trackUI], flags: 4096 | 32768 })
        await ctx.write({
          content:
            t?.grab?.sentToDm ||
            "✅ I've sent you the track details in your DMs."
        })
        scheduleResponseAutoDelete(ctx)
      } catch (error) {
        console.error('DM Error:', error)
        await ctx.write({
          content:
            t?.grab?.dmError ||
            "❌ I couldn't send you a DM. Please check your privacy settings."
        })
        scheduleResponseAutoDelete(ctx)
      }
    } catch (error: unknown) {
      console.error('Grab Command Error:', error)
      if (isExpiredInteraction(error)) return

      const lang = getContextLanguage(ctx)
      const t = ctx.t.get(lang)

      await ctx.write({
        content:
          t?.grab?.dmError || 'An error occurred while grabbing the song.'
      })
      scheduleResponseAutoDelete(ctx)
    }
  }
}
