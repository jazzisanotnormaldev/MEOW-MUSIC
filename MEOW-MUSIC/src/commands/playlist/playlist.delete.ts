import {
  type CommandContext,
  createStringOption,
  Declare,
  Options,
  SubCommand
} from 'seyfert'
import {
  createEmbed,
  handlePlaylistAutocomplete,
  invalidatePlaylistNameCache
} from '../../shared/utils.ts'
import {
  getDatabase,
  getPlaylistsCollection,
  getTracksCollection
} from '../../utils/db.ts'
import { getContextTranslations } from '../../utils/i18n.ts'
import { scheduleResponseAutoDelete } from '../../utils/interactions.ts'

const playlistsCol = () => getPlaylistsCollection()
const tracksCol = () => getTracksCollection()

type PlaylistDeleteTextLike = {
  notFound?: string
  notFoundDesc?: string
  deleted?: string
  deletedDesc?: string
}

const options = {
  name: createStringOption({
    description: 'Playlist name',
    required: true,
    autocomplete: async (interaction) => {
      return handlePlaylistAutocomplete(interaction, playlistsCol())
    }
  })
}
@Declare({
  name: 'delete',
  description: '🗑️ Delete a playlist'
})
@Options(options)
export class DeleteCommand extends SubCommand {
  async run(ctx: CommandContext) {
    const { name: playlistName } = ctx.options as { name: string }
    const userId = ctx.author.id
    const t = (
      getContextTranslations(ctx) as {
        playlist?: { delete?: PlaylistDeleteTextLike }
      }
    ).playlist?.delete

    const playlist = playlistsCol().findOne(
      {
        userId,
        name: playlistName
      },
      { fields: ['_id'] }
    )

    if (!playlist) {
      await ctx.write({
        embeds: [
          createEmbed(
            'error',
            t?.notFound || 'Playlist Not Found',
            (t?.notFoundDesc || 'No playlist named "{name}" exists!').replace(
              '{name}',
              playlistName
            )
          )
        ]
      })
      scheduleResponseAutoDelete(ctx)
      return
    }

    getDatabase().transaction(() => {
      const playlistId = playlist._id
      if (playlistId) {
        tracksCol().delete({ playlistId })
        playlistsCol().delete({ _id: playlistId })
      }
    })
    invalidatePlaylistNameCache(userId)

    const embed = createEmbed(
      'success',
      t?.deleted || 'Playlist Deleted',
      (t?.deletedDesc || 'Successfully deleted playlist "{name}"').replace(
        '{name}',
        playlistName
      )
    )
    await ctx.write({ embeds: [embed] })
    scheduleResponseAutoDelete(ctx)
  }
}
