import { Cooldown } from '@slipher/cooldown'
import {
  type CommandContext,
  createBooleanOption,
  createStringOption,
  Declare,
  Middlewares,
  Options,
  SubCommand
} from 'seyfert'
import {
  decidePlaylistPlayer,
  enqueueTracksAndCount
} from '../../events/playlistPlayback.ts'
import { ICONS } from '../../shared/constants.ts'
import type {
  PlayerLike,
  ResolveResultLike,
  TrackLike,
  UserLike
} from '../../shared/helperTypes.ts'
import { maybeStartPlayback } from '../../shared/playback.ts'
import { getOrCreatePlayer } from '../../shared/player.ts'
import { buildTrackResolveQueries } from '../../shared/playlist_format.ts'
import {
  durationsMatch,
  isSpotifyTrack,
  pickSpotifyMatch,
  resolveSpotifyTrack
} from '../../shared/spotifyMatch.ts'
import type { Track } from '../../shared/types.ts'
import {
  createEmbed,
  formatDuration,
  handlePlaylistAutocomplete,
  shuffleArray
} from '../../shared/utils.ts'
import { getPlaylistsCollection, getTracksCollection } from '../../utils/db.ts'
import { getContextTranslations } from '../../utils/i18n.ts'
import {
  safeDefer,
  scheduleResponseAutoDelete
} from '../../utils/interactions.ts'

const playlistsCol = () => getPlaylistsCollection()
const tracksCol = () => getTracksCollection()
const MAX_RESOLVE_CONCURRENCY = 6

type PlaylistTrackDoc = Pick<
  Track,
  'uri' | 'source' | 'identifier' | 'title' | 'author' | 'isrc' | 'duration'
>

type ResolvedQueueTrack = TrackLike

type PlaylistResolverLike = {
  resolve: (opts: {
    query: string
    requester: UserLike
    source?: string
  }) => Promise<ResolveResultLike<ResolvedQueueTrack> & { loadType?: string }>
}

type PlaylistPlayTextLike = {
  notFound?: string
  notFoundDesc?: string
  empty?: string
  emptyDesc?: string
  noVoiceChannel?: string
  noVoiceChannelDesc?: string
  loadFailed?: string
  loadFailedDesc?: string
  shuffling?: string
  playing?: string
  playlist?: string
  loaded?: string
  duration?: string
  channel?: string
  mode?: string
  shuffled?: string
  sequential?: string
  inQueue?: string
  playFailed?: string
  playFailedDesc?: string
}

const options = {
  playlist: createStringOption({
    description: 'Playlist name to play',
    required: true,
    autocomplete: async (interaction) =>
      handlePlaylistAutocomplete(interaction, playlistsCol())
  }),
  shuffle: createBooleanOption({
    description: 'Whether to shuffle tracks before playing',
    required: false
  })
}

const _functions = {
  async resolveTrack(
    aqua: PlaylistResolverLike,
    track: PlaylistTrackDoc,
    requester: UserLike
  ): Promise<ResolvedQueueTrack | null> {
    const uri = track?.uri
    if (!uri) return null

    try {
      const sourceStr = String(track?.source || '').toLowerCase()
      const queries = buildTrackResolveQueries(track)
      const stored = {
        title: track.title,
        author: track.author,
        length: track.duration || 0
      }
      const storedId =
        track.identifier && !track.identifier.startsWith('isrc:')
          ? track.identifier
          : null
      const identifierOf = (candidate: ResolvedQueueTrack): string =>
        String(
          (candidate as { info?: { identifier?: string } }).info?.identifier ??
            (candidate as { identifier?: string }).identifier ??
            ''
        )
      let fallback: ResolvedQueueTrack | null = null
      let spotifyAttempted = false

      for (const query of queries) {
        const isUrl = /^https?:\/\//.test(query)
        const identityQuery = isUrl || query.startsWith('isrc:')
        const res = await aqua.resolve({
          query,
          requester,
          ...(query.startsWith('isrc:')
            ? { source: 'spsearch' }
            : sourceStr.includes('youtube') && !isUrl
              ? { source: 'ytsearch' }
              : {})
        })

        const loadType = String(res?.loadType || '').toUpperCase()
        if (!res || loadType === 'LOAD_FAILED' || loadType === 'NO_MATCHES') {
          continue
        }

        const tracks = (Array.isArray(res.tracks) ? res.tracks : []).filter(
          Boolean
        ) as ResolvedQueueTrack[]
        if (!tracks.length) continue
        if (!fallback && identityQuery)
          fallback = tracks[0] as ResolvedQueueTrack

        if (storedId) {
          const exact = tracks.find(
            (candidate) => identifierOf(candidate) === storedId
          )
          if (exact && !isSpotifyTrack(exact)) return exact
        }

        const spotifyFirst = tracks.find((candidate) =>
          isSpotifyTrack(candidate)
        )
        if (spotifyFirst) {
          if (!fallback) fallback = spotifyFirst
          if (!spotifyAttempted) {
            spotifyAttempted = true
            const matched = await resolveSpotifyTrack({
              aqua,
              track: spotifyFirst,
              requester
            })
            if (matched) return matched
          }
          continue
        }

        const picked = pickSpotifyMatch(tracks, stored)
        if (picked) {
          const pickedLength = Number(
            (picked as { info?: { length?: number } }).info?.length ??
              (picked as { length?: number }).length ??
              0
          )
          const durationKnown = (track.duration || 0) > 0 && pickedLength > 0
          if (!durationKnown || durationsMatch(stored, picked)) return picked
        }
      }
      return fallback
    } catch {
      return null
    }
  },

  async resolveTracksConcurrently<TItem, TResult>(
    items: TItem[],
    limit: number,
    fn: (item: TItem, index: number) => Promise<TResult | null>
  ): Promise<TResult[]> {
    const len = items.length
    if (!len) return []

    const cap = Math.min(limit > 0 ? limit : 1, len)
    const results: Array<TResult | null> = new Array(len)
    let nextIndex = 0

    const getNextIndex = (): number => {
      const idx = nextIndex
      nextIndex += 1
      return idx
    }

    const workers = Array.from({ length: cap }, async () => {
      while (true) {
        const idx = getNextIndex()
        if (idx >= len) break

        try {
          const item = items[idx]
          if (item !== undefined) {
            results[idx] = await fn(item, idx)
          }
        } catch (error) {
          console.error(`Track resolution failed for index ${idx}:`, error)
          results[idx] = null
        }
      }
    })

    await Promise.all(workers)

    return results.filter((result): result is TResult => result !== null)
  },

  getChannelName(vc: { channel: { name: string }; channelId: string }) {
    return vc?.channel?.name || vc?.channelId || 'Voice'
  },

  async writeError(ctx: CommandContext, title: string, desc: string) {
    await ctx.write({
      embeds: [createEmbed('error', title, desc)]
    })
    scheduleResponseAutoDelete(ctx)
  },

  async editError(ctx: CommandContext, title: string, desc: string) {
    await ctx.editOrReply({ embeds: [createEmbed('error', title, desc)] })
    scheduleResponseAutoDelete(ctx)
  }
}

@Declare({
  name: 'play',
  description: '🎵 Play a playlist'
})
@Options(options)
@Cooldown.user(20000, { uses: 2 })
@Middlewares(['checkVoice'])
export class PlayCommand extends SubCommand {
  async run(ctx: CommandContext) {
    const { playlist: playlistName, shuffle = false } = ctx.options as {
      playlist: string
      shuffle?: boolean
    }

    const translations = getContextTranslations(ctx) as {
      playlist?: { play?: PlaylistPlayTextLike }
    }
    const tp = translations.playlist?.play

    const playlistDb = playlistsCol().findOne(
      {
        userId: ctx.author.id,
        name: playlistName
      },
      {
        fields: ['_id', 'playCount', 'totalDuration']
      }
    )

    if (!playlistDb) {
      return _functions.writeError(
        ctx,
        tp?.notFound || 'Playlist Not Found',
        (tp?.notFoundDesc || 'No playlist named "{name}" exists!').replace(
          '{name}',
          playlistName
        )
      )
    }

    const dbTracks = tracksCol().find(
      { playlistId: playlistDb._id },
      {
        sort: { addedAt: 1, _id: 1 },
        fields: [
          'uri',
          'source',
          'identifier',
          'title',
          'author',
          'isrc',
          'duration'
        ]
      }
    ) as PlaylistTrackDoc[]
    if (!Array.isArray(dbTracks) || dbTracks.length === 0) {
      return _functions.writeError(
        ctx,
        tp?.empty || 'Empty Playlist',
        tp?.emptyDesc || 'This playlist has no tracks to play!'
      )
    }

    if (!(await safeDefer(ctx))) return

    const voiceState = await ctx.member?.voice()
    if (!voiceState?.channelId) {
      return _functions.editError(
        ctx,
        tp?.noVoiceChannel || 'No Voice Channel',
        tp?.noVoiceChannelDesc || 'Join a voice channel to play a playlist'
      )
    }

    try {
      const guildId = ctx.guildId as string
      const existingPlayer = ctx.client.aqua.players.get(guildId) as
        | PlayerLike
        | undefined
      const playerDecision = decidePlaylistPlayer(
        existingPlayer,
        voiceState.channelId
      )
      if (playerDecision.action === 'reject') {
        return _functions.editError(
          ctx,
          tp?.playFailed || 'Play Failed',
          'You must be in the same voice channel as the player.'
        )
      }
      const player = getOrCreatePlayer(ctx.client, {
        guildId,
        voiceChannel: voiceState.channelId,
        textChannel: ctx.channelId
      }) as PlayerLike | undefined
      if (!player) {
        return _functions.editError(
          ctx,
          tp?.playFailed || 'Play Failed',
          tp?.playFailedDesc ||
            'Could not play playlist. Please try again later.'
        )
      }

      const total = dbTracks.length
      const tracks = shuffle ? shuffleArray(dbTracks.slice()) : dbTracks

      const resolvedTracks = await _functions.resolveTracksConcurrently(
        tracks,
        MAX_RESOLVE_CONCURRENCY,
        (track) =>
          _functions.resolveTrack(ctx.client.aqua, track, ctx.interaction.user)
      )

      if (!resolvedTracks.length) {
        return _functions.editError(
          ctx,
          tp?.loadFailed || 'Load Failed',
          tp?.loadFailedDesc ||
            'Could not load any tracks from this playlist. The tracks may no longer be available.'
        )
      }

      const loadedCount = await enqueueTracksAndCount(
        resolvedTracks,
        (track) => {
          if (typeof player.queue?.add !== 'function')
            throw new Error('Player queue is unavailable')
          return player.queue.add(track)
        }
      )

      if (loadedCount === 0) {
        return _functions.editError(
          ctx,
          tp?.loadFailed || 'Load Failed',
          tp?.loadFailedDesc ||
            'Could not load any tracks from this playlist. The tracks may no longer be available.'
        )
      }

      try {
        playlistsCol().update(
          { _id: playlistDb._id },
          {
            playCount: (playlistDb.playCount || 0) + 1,
            lastPlayedAt: new Date().toISOString()
          }
        )
      } catch (dbError) {
        console.error('Database error updating playlist stats:', dbError)
      }

      void maybeStartPlayback(player).catch(() => {})

      const failedCount = total - loadedCount

      await ctx.editOrReply({
        embeds: [
          createEmbed(
            'success',
            shuffle
              ? tp?.shuffling || 'Shuffling Playlist'
              : tp?.playing || 'Playing Playlist',
            failedCount > 0
              ? `\n\n⚠️ ${failedCount} track(s) could not be loaded`
              : null,
            [
              {
                name: `${ICONS.playlist} ${tp?.playlist || 'Playlist'}`,
                value: `**${playlistName}**`,
                inline: true
              },
              {
                name: `${ICONS.tracks} ${tp?.loaded || 'Loaded'}`,
                value: `${loadedCount}/${total} tracks`,
                inline: true
              },
              {
                name: `${ICONS.duration} ${tp?.duration || 'Duration'}`,
                value: formatDuration(playlistDb.totalDuration || 0),
                inline: true
              },
              {
                name: `${ICONS.music} ${tp?.channel || 'Channel'}`,
                value: _functions.getChannelName(
                  voiceState as { channel: { name: string }; channelId: string }
                ),
                inline: true
              },
              {
                name: `${ICONS.shuffle} ${tp?.mode || 'Mode'}`,
                value: shuffle
                  ? tp?.shuffled || 'Shuffled'
                  : tp?.sequential || 'Sequential',
                inline: true
              },
              {
                name: `${ICONS.tracks} ${tp?.inQueue || 'In Queue'}`,
                value: `${player.queue?.size ?? loadedCount} track(s)`,
                inline: true
              }
            ]
          )
        ]
      })
      scheduleResponseAutoDelete(ctx)
    } catch (err) {
      return _functions.editError(
        ctx,
        tp?.playFailed || 'Play Failed',
        `${
          tp?.playFailedDesc ||
          'Could not play playlist. Please try again later.'
        }\n\nError: ${err instanceof Error ? err.message : 'Unknown error'}`
      )
    }
  }
}
