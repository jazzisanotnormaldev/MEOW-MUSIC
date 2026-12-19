import {
  Command,
  type CommandContext,
  createStringOption,
  Declare,
  Embed,
  Middlewares,
  Options
} from 'seyfert'
import type { TrackLike } from '../shared/helperTypes.ts'
import {
  ensurePlayerForVoice,
  isOfficialAudioTrack,
  pickOfficialAudioMatch,
  resolveWithFallback
} from '../shared/playback.ts'
import {
  clearAutoplaySuppression,
  clearAutoResumeSuppression
} from '../shared/playbackIntent.ts'
import {
  getRadioSeedSession,
  recordLikedArtists,
  setRadioSeedSession
} from '../shared/smartRadio.ts'
import { isSpotifyTrack, resolveSpotifyTrack } from '../shared/spotifyMatch.ts'
import { handlePlaylistAutocomplete } from '../shared/utils.ts'
import { getPlaylistsCollection, getPlaylistTracks } from '../utils/db.ts'
import { updateGuildSettingsSync } from '../utils/db_helper.ts'
import { safeDefer, scheduleResponseAutoDelete } from '../utils/interactions.ts'

const playlistsCol = () => getPlaylistsCollection()
const EMBED_COLOR = 0x100e09

const options = {
  query: createStringOption({
    description: 'Song, artist, or saved playlist name to seed the station',
    required: true,
    autocomplete: async (interaction) =>
      handlePlaylistAutocomplete(interaction, playlistsCol())
  })
}

type ResolveLike = { tracks?: TrackLike[] }

const resolveAqua = async (
  ctx: CommandContext,
  query: string,
  source?: string
): Promise<ResolveLike> =>
  (await ctx.client.aqua.resolve({
    query,
    requester: ctx.interaction.user,
    ...(source ? { source } : {})
  })) as ResolveLike

const verifySeed = async (
  ctx: CommandContext,
  candidate: TrackLike | undefined
): Promise<TrackLike | null> => {
  if (!candidate) return null
  let track: TrackLike = candidate

  if (isSpotifyTrack(track)) {
    const matched = await resolveSpotifyTrack<TrackLike>({
      aqua: ctx.client.aqua,
      track,
      requester: ctx.interaction.user
    })
    if (matched) track = matched
  }

  if (!isOfficialAudioTrack(track)) {
    const query = [
      track.info?.title ?? track.title,
      track.info?.author ?? track.author
    ]
      .filter(Boolean)
      .join(' ')
      .trim()
    if (query) {
      const found = await resolveAqua(ctx, query, 'ytsearch')
      const match = pickOfficialAudioMatch(found.tracks ?? [], track, query)
      if (match) track = match
    }
  }

  return track
}

const replyError = async (ctx: CommandContext, content: string) => {
  await ctx.editResponse({ content })
  scheduleResponseAutoDelete(ctx)
}

@Declare({
  name: 'radio',
  description: 'Start Smart Radio from a song, artist, or saved playlist.'
})
@Options(options)
@Middlewares(['checkVoice'])
export default class RadioCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    const guildId = ctx.guildId
    if (!guildId) return
    const { query } = ctx.options as { query: string }
    const seedQuery = query.trim()

    try {
      if (!(await safeDefer(ctx))) return

      const player = await ensurePlayerForVoice(ctx, ctx.channelId)
      if (!player) {
        await replyError(
          ctx,
          '❌ Join a voice channel first to start Smart Radio.'
        )
        return
      }

      const userId = ctx.author.id
      const savedPlaylists = playlistsCol().find(
        { userId },
        { fields: ['_id', 'name'] }
      ) as { _id: string; name: string }[]
      const playlist = savedPlaylists.find(
        (entry) => entry.name.toLowerCase() === seedQuery.toLowerCase()
      )

      let seedTrack: TrackLike | null = null
      let seedLabel = seedQuery
      let seedDetail: string | null = null

      if (playlist) {
        const entries = getPlaylistTracks(playlist._id, {
          limit: 50,
          fields: ['title', 'author', 'uri', 'duration']
        })
        if (!entries.length) {
          await replyError(
            ctx,
            `❌ Playlist "${playlist.name}" is empty — add tracks first.`
          )
          return
        }
        const first = entries[0] as {
          uri?: string
          title?: string
          author?: string
        }
        const resolved = first.uri
          ? await resolveAqua(ctx, first.uri)
          : { tracks: [] }
        seedTrack = await verifySeed(ctx, resolved.tracks?.[0])
        if (!seedTrack) {
          await replyError(
            ctx,
            `❌ Could not load "${playlist.name}" from NodeLink.`
          )
          return
        }
        recordLikedArtists(
          guildId,
          entries.map((entry) => entry.author)
        )
        setRadioSeedSession(guildId, entries)
        console.log(
          `[Radio] guild=${guildId} session set: ${getRadioSeedSession(guildId)?.length ?? 0} seed track(s) from playlist "${playlist.name}"`
        )
        seedLabel = `playlist "${playlist.name}"`
        seedDetail = `Rotating through ${entries.length} playlist tracks for variety.`
      } else {
        const result = await resolveWithFallback({
          client: ctx.client,
          query: seedQuery,
          requester: ctx.interaction.user
        })
        const tracks = (
          Array.isArray(result.tracks) ? result.tracks : []
        ) as TrackLike[]
        if (!tracks.length) {
          await replyError(ctx, `❌ No tracks found for "${seedQuery}".`)
          return
        }
        const candidate =
          tracks.find((track) => isOfficialAudioTrack(track)) ?? tracks[0]
        seedTrack = await verifySeed(ctx, candidate)
        if (!seedTrack) {
          await replyError(
            ctx,
            `❌ Could not start a station from "${seedQuery}".`
          )
          return
        }
        setRadioSeedSession(guildId, [
          {
            title: seedTrack.info?.title ?? seedTrack.title ?? seedQuery,
            author: seedTrack.info?.author ?? seedTrack.author ?? '',
            uri: seedTrack.info?.uri ?? seedTrack.uri ?? ''
          }
        ])
        seedLabel = seedTrack.info?.title ?? seedTrack.title ?? seedQuery
        console.log(
          `[Radio] guild=${guildId} session set: 1 seed track ("${seedLabel}")`
        )
      }

      clearAutoplaySuppression(guildId)
      clearAutoResumeSuppression(guildId)
      updateGuildSettingsSync(guildId, { autoplayEnabled: true })
      player.setAutoplay?.(true)
      player.queue?.clear?.()
      await (
        player as unknown as {
          play?: (track?: unknown) => Promise<unknown>
        }
      ).play?.(seedTrack)

      const embed = new Embed().setColor(EMBED_COLOR).setTimestamp()
      embed.setTitle('📻 Smart Radio')
      embed.setDescription(
        `Seed: **${seedLabel}**${seedDetail ? `\n${seedDetail}` : ''}\nAutoplay is on — use 👍 / 👎 on the now-playing card to tune it.`
      )

      await ctx.editResponse({ embeds: [embed] })
      scheduleResponseAutoDelete(ctx)
    } catch (error) {
      console.error('[radio] failed:', error)
      await replyError(
        ctx,
        '❌ Could not start Smart Radio. Please try again.'
      ).catch(() => undefined)
    }
  }
}
