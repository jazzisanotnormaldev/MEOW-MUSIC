import {
  Command,
  type CommandContext,
  Container,
  createStringOption,
  Declare,
  Middlewares,
  Options
} from 'seyfert'
import { MUSIC_PLATFORMS } from '../shared/emojis.ts'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import type {
  ComponentCollectorLike,
  ComponentCollectorSourceLike,
  InteractionLike,
  PlayerLike,
  TrackLike
} from '../shared/helperTypes.ts'
import {
  ensurePlayerForVoice,
  maybeStartPlayback,
  resolveWithFallback
} from '../shared/playback.ts'
import { formatDuration, truncate } from '../shared/utils.ts'
import { authorizeVoiceControl } from '../shared/voiceAuthorization.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import {
  getMemberVoiceState,
  safeDefer,
  scheduleResponseAutoDelete
} from '../utils/interactions.ts'

const CONFIG = Object.freeze({
  INTERACTION_TIMEOUT: 45000,
  MAX_RESULTS: 5,
  DEFAULT_PLATFORM: 'youtube' as keyof typeof MUSIC_PLATFORMS,
  BUTTON_STYLE_SELECTION: 2,
  MAX_QUERY_LENGTH: 100,
  MIN_QUERY_LENGTH: 2
})

const REGEX_PATTERNS = Object.freeze({
  CUSTOM_EMOJI: /^<:([a-zA-Z0-9_]+):(\d+)>$/,
  DURATION_PARTS: /(\d+):(\d+)/,
  CLEAN_QUERY: /[^\w\s-]/g,
  WHITESPACE: /\s+/g
})

const UI_LIMITS = Object.freeze({
  TITLE: 46,
  AUTHOR: 28
})

const parseEmoji = (emoji: string): { name: string; id?: string } | null => {
  const match = REGEX_PATTERNS.CUSTOM_EMOJI.exec(emoji)
  return match
    ? { name: match[1] as string, id: match[2] as string }
    : { name: emoji }
}

const sanitizeQuery = (query: string): string => {
  return query
    .replace(REGEX_PATTERNS.CLEAN_QUERY, '')
    .replace(REGEX_PATTERNS.WHITESPACE, ' ')
    .trim()
    .slice(0, CONFIG.MAX_QUERY_LENGTH)
}

type MusicPlatform = (typeof MUSIC_PLATFORMS)[keyof typeof MUSIC_PLATFORMS]

type SearchTrackLike = TrackLike & {
  platform?: {
    emoji?: string
  } | null
}

type SearchTextLike = {
  common?: {
    unknown?: string
  }
  player?: {
    author?: string
  }
  commands?: {
    search?: {
      name?: string
    }
  }
  search: {
    invalidQuery: string
    noResults: string
    genericError: string
    noVoiceChannel: string
    failedToJoinVoice: string
    trackAdded: string
    searchError: string
  }
}

type SearchInteractionLike = InteractionLike & {
  customId: string
  deferUpdate: () => Promise<unknown>
  followup: (
    payload: { content: string; flags?: number },
    fetchReply?: boolean
  ) => Promise<unknown>
  editOrReply: (payload: object) => Promise<unknown>
}

const followupAndAutoDelete = async (
  i: SearchInteractionLike,
  content: string
): Promise<void> => {
  const sent = (await i.followup({ content }, true)) as
    | { id?: string }
    | undefined
  const raw = (
    i as unknown as {
      interaction?: { deleteMessage?: (id: string) => Promise<unknown> }
    }
  ).interaction
  if (sent?.id && typeof raw?.deleteMessage === 'function') {
    const messageId = sent.id
    const timer = setTimeout(() => {
      void Promise.resolve(raw.deleteMessage?.(messageId)).catch(() => {})
    }, 3_000)
    timer.unref?.()
  }
}

type SearchMessageLike = ComponentCollectorSourceLike<SearchInteractionLike> & {
  delete?: () => Promise<unknown>
  edit?: (payload: { components: Container[] | [] }) => Promise<unknown>
}

type TextDisplayComponent = { type: 10; content: string }
type DividerComponent = { type: 14; divider: true; spacing: 1 | 2 }
type ButtonComponent = {
  type: 2
  custom_id: string
  label: string
  emoji?: { name: string; id?: string }
  style: number
  disabled?: boolean
}
type ActionRowComponent = { type: 1; components: ButtonComponent[] }
type SectionComponent = {
  type: 9
  components: TextDisplayComponent[]
  accessory: ButtonComponent
}

const options = {
  query: createStringOption({
    description: 'The song you want to search for',
    required: true
  }),
  platform: createStringOption({
    description: 'Choose which platform to search first',
    required: false,
    choices: [
      { name: 'YouTube', value: 'youtube' },
      { name: 'SoundCloud', value: 'soundcloud' },
      { name: 'Spotify', value: 'spotify' },
      { name: 'Deezer', value: 'deezer' }
    ]
  })
}

@Options(options)
@Middlewares(['checkVoice'])
@Declare({
  name: 'search',
  description: 'Search for a song on music platforms'
})
export default class SearchCommand extends Command {
  private activeCollectors = new WeakSet<
    ComponentCollectorLike<SearchInteractionLike>
  >()

  public override async run(ctx: CommandContext): Promise<void> {
    const lang = getContextLanguage(ctx)
    const thele = ctx.t.get(lang) as unknown as SearchTextLike
    const { query, platform = 'youtube' } = ctx.options as {
      query: string
      platform?: string
    }

    const cleanQuery = sanitizeQuery(query)
    if (cleanQuery.length < CONFIG.MIN_QUERY_LENGTH) {
      await ctx.write({ content: thele.search.invalidQuery })
      scheduleResponseAutoDelete(ctx)
      return
    }

    if (!(await safeDefer(ctx, true))) return

    try {
      const player = await this.getOrCreatePlayer(ctx, thele)
      if (!player) return

      const platformKey = platform as keyof typeof MUSIC_PLATFORMS
      const selectedPlatform =
        MUSIC_PLATFORMS[platformKey] || MUSIC_PLATFORMS.youtube

      const { tracks, platform: resolvedPlatform } = await this.searchTracks(
        ctx,
        cleanQuery,
        selectedPlatform.source,
        selectedPlatform
      )

      if (!tracks.length) {
        await ctx.editResponse({ content: thele.search.noResults })
        return
      }

      const message = await this.sendSearchPreview(
        ctx,
        cleanQuery,
        tracks,
        resolvedPlatform ?? selectedPlatform,
        thele
      )
      if (!message) {
        await ctx
          .editResponse({ content: thele.search.genericError })
          .catch(() => undefined)
        return
      }

      this.setupInteractionHandler(message, ctx, cleanQuery, tracks, thele)
    } catch (error: unknown) {
      console.error('Search command error:', error)
      if (isExpiredInteraction(error)) return
      await ctx.editResponse({ content: thele.search.genericError })
    }
  }

  private async getOrCreatePlayer(
    ctx: CommandContext,
    thele: SearchTextLike
  ): Promise<PlayerLike | null> {
    try {
      const player = await ensurePlayerForVoice(ctx, ctx.channelId)
      if (!player) {
        await ctx.editResponse({ content: thele.search.noVoiceChannel })
        return null
      }
      return player
    } catch (error) {
      console.error('Failed to create player:', error)
      await ctx.editResponse({ content: thele.search.failedToJoinVoice })
      return null
    }
  }

  private async searchTracks(
    ctx: CommandContext,
    query: string,
    source: string,
    fallbackPlatform?: MusicPlatform
  ): Promise<{ tracks: SearchTrackLike[]; platform?: MusicPlatform }> {
    try {
      const result = await resolveWithFallback({
        client: ctx.client,
        query,
        requester: ctx.interaction.user,
        source,
        timeoutMs: 6_000,
        totalTimeoutMs: 18_000
      })
      const tracks = Array.isArray(result.tracks)
        ? (result.tracks.slice(0, CONFIG.MAX_RESULTS) as SearchTrackLike[])
        : []
      if (
        (process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true'
      ) {
        console.log(
          `[Search] source=${result.source ?? 'unknown'} tracks=${tracks.length}`
        )
      }
      return {
        tracks,
        platform: this.platformForSource(result.source, fallbackPlatform)
      }
    } catch (error: unknown) {
      console.error(`Search tracks error for ${source}:`, error)
      return { tracks: [] }
    }
  }

  private platformForSource(
    source: string | undefined,
    fallback?: MusicPlatform
  ): MusicPlatform | undefined {
    if (!source) return fallback
    return (
      Object.values(MUSIC_PLATFORMS).find(
        (platform) => platform.source === source
      ) ?? fallback
    )
  }

  private async sendSearchPreview(
    ctx: CommandContext,
    query: string,
    tracks: SearchTrackLike[],
    platform: MusicPlatform,
    thele: SearchTextLike
  ): Promise<SearchMessageLike | null> {
    for (const useCustomEmoji of [true, false] as const) {
      try {
        const searchContainer = this.createSearchContainer(
          query,
          tracks,
          platform,
          thele,
          useCustomEmoji
        )
        return (await ctx.editResponse({
          components: [searchContainer],
          flags: 32768
        })) as SearchMessageLike
      } catch (error) {
        console.error(
          `Search preview failed (customEmoji=${useCustomEmoji}):`,
          error
        )
        if (isExpiredInteraction(error)) return null
      }
    }

    try {
      return (await ctx.editResponse(
        this.createLegacyPreview(query, tracks, thele)
      )) as SearchMessageLike
    } catch (error) {
      console.error('Search legacy preview failed:', error)
      return null
    }
  }

  private createLegacyPreview(
    query: string,
    tracks: SearchTrackLike[],
    thele: SearchTextLike
  ): Parameters<CommandContext['write']>[0] {
    const rows = tracks.map((track, index) => {
      const title = truncate(
        String(track.info?.title || track.title || 'Unknown'),
        UI_LIMITS.TITLE
      )
      return {
        label: truncate(`${index + 1}. ${title}`, 80),
        custom_id: `ignore_select_${index}`,
        style: index === 0 ? 1 : CONFIG.BUTTON_STYLE_SELECTION
      }
    })

    const lines = tracks.map((track, index) => {
      const title = truncate(
        String(track.info?.title || track.title || 'Unknown'),
        UI_LIMITS.TITLE
      )
      const author = truncate(
        String(
          track.info?.author ||
            track.author ||
            thele.common?.unknown ||
            'Unknown'
        ),
        UI_LIMITS.AUTHOR
      )
      const uri = String(track.info?.uri || track.uri || '#')
      return `**${index + 1}.** [\`${title}\`](${uri}) — ${author}`
    })

    return {
      content: [
        `### 🔎 Search results for \`${query}\``,
        ...lines,
        '',
        '-# Buttons expire after 45 seconds.'
      ].join('\n'),
      components: rows.map((row) => ({
        type: 1,
        components: [{ type: 2, ...row }]
      }))
    }
  }

  private createTrackLine(
    track: SearchTrackLike,
    index: number,
    platform: MusicPlatform,
    thele: SearchTextLike,
    useCustomEmoji = true
  ): string {
    const emoji = useCustomEmoji
      ? track.platform?.emoji || platform.emoji
      : platform.icon
    const titleValue = String(track.info?.title || track.title || 'Unknown')
    const title = truncate(titleValue, UI_LIMITS.TITLE)
    const author = truncate(
      String(
        track.info?.author || track.author || thele.common?.unknown || 'Unknown'
      ),
      UI_LIMITS.AUTHOR
    )
    const uri = String(track.info?.uri || track.uri || '#')
    const length = Number(track.info?.length || track.length || 0)
    const authorLabel = String(thele.player?.author || 'Author')

    return [
      `**${index + 1}** ${emoji} [\`${title}\`](${uri})`,
      `-# ${formatDuration(length)} | ${authorLabel}: ${author}`
    ].join('\n')
  }

  private createTrackSection(
    track: SearchTrackLike,
    index: number,
    platform: MusicPlatform,
    thele: SearchTextLike,
    useCustomEmoji = true
  ): SectionComponent {
    return {
      type: 9,
      components: [
        {
          type: 10,
          content: this.createTrackLine(
            track,
            index,
            platform,
            thele,
            useCustomEmoji
          )
        }
      ],
      accessory: {
        type: 2,
        custom_id: `ignore_select_${index}`,
        label: index === 0 ? 'Play First' : 'Play',
        style: index === 0 ? 1 : CONFIG.BUTTON_STYLE_SELECTION
      }
    }
  }

  private createSearchContainer(
    query: string,
    tracks: SearchTrackLike[],
    platform: MusicPlatform,
    thele: SearchTextLike,
    useCustomEmoji = true
  ): Container {
    const components: Array<
      | TextDisplayComponent
      | DividerComponent
      | ActionRowComponent
      | SectionComponent
    > = [
      {
        type: 10,
        content: `## 🐈 MEOW MUSIC\n-# Search · \`${query}\` · ${platform.name}`
      },
      {
        type: 1,
        components: this.createPlatformButtons(platform, useCustomEmoji)
      },
      { type: 14, divider: true, spacing: 2 },
      ...tracks.flatMap((track, index) => {
        const rows: Array<SectionComponent | DividerComponent> = [
          this.createTrackSection(track, index, platform, thele, useCustomEmoji)
        ]
        if (index < tracks.length - 1) {
          rows.push({ type: 14, divider: true, spacing: 1 })
        }
        return rows
      })
    ]

    return new Container({
      components,
      accent_color: platform.color
    })
  }

  private createPlatformButtons(
    currentPlatform: MusicPlatform,
    useCustomEmoji = true
  ): ButtonComponent[] {
    return Object.entries(MUSIC_PLATFORMS).map(([key, platform]) => {
      const emoji = useCustomEmoji
        ? parseEmoji(platform.emoji) || parseEmoji(platform.icon)
        : parseEmoji(platform.icon)
      const isActive = platform.name === currentPlatform.name

      return {
        type: 2,
        custom_id: `ignore_platform_${key.toLowerCase()}`,
        label: platform.name,
        ...(emoji && { emoji }),
        style: isActive ? 4 : platform.style,
        disabled: isActive
      }
    })
  }

  private setupInteractionHandler(
    message: SearchMessageLike,
    ctx: CommandContext,
    query: string,
    tracks: SearchTrackLike[],
    thele: SearchTextLike
  ): void {
    let collector: ComponentCollectorLike<SearchInteractionLike> | undefined
    collector = message.createComponentCollector?.({
      filter: (i: SearchInteractionLike) =>
        i.user.id === ctx.interaction.user.id,
      idle: CONFIG.INTERACTION_TIMEOUT,
      onStop: () => {
        if (collector) this.activeCollectors.delete(collector)
        if (typeof message.delete === 'function') {
          message.delete().catch(() => {
            if (typeof message.edit === 'function') {
              message.edit({ components: [] }).catch(() => {})
            }
          })
          return
        }
        if (typeof message.edit === 'function') {
          message.edit({ components: [] }).catch(() => {})
        }
      }
    })
    if (!collector) return

    this.activeCollectors.add(collector)

    for (let i = 0; i < Math.min(tracks.length, CONFIG.MAX_RESULTS); i++) {
      collector.run(
        `ignore_select_${i}`,
        async (interaction: SearchInteractionLike) => {
          try {
            await interaction.deferUpdate()
            await this.handleTrackSelection(interaction, ctx, tracks, thele)
          } catch (error) {
            console.error('Track selection error:', error)
          }
        }
      )
    }

    Object.keys(MUSIC_PLATFORMS).forEach((key) => {
      collector.run(
        `ignore_platform_${key.toLowerCase()}`,
        async (interaction: SearchInteractionLike) => {
          try {
            await interaction.deferUpdate()
            await this.handlePlatformSwitch(
              interaction,
              ctx,
              query,
              tracks,
              thele
            )
          } catch (error) {
            console.error('Platform switch error:', error)
          }
        }
      )
    })
  }

  private async handleTrackSelection(
    i: SearchInteractionLike,
    ctx: CommandContext,
    tracks: SearchTrackLike[],
    thele: SearchTextLike
  ): Promise<void> {
    const guildId = i.guildId ?? ctx.guildId
    const player = guildId
      ? (ctx.client.aqua.players.get(guildId) as PlayerLike | undefined)
      : undefined
    const memberVoice = await getMemberVoiceState(i)
    const authorization = authorizeVoiceControl({
      guildId,
      memberId: i.user.id,
      memberChannelId: memberVoice?.channelId ?? null,
      playerChannelId: player?.voiceChannel ?? null,
      hasPlayer: Boolean(player),
      requirePlayer: true,
      playerDestroyed: player?.destroyed === true
    })
    if (!authorization.ok || !player) {
      await followupAndAutoDelete(
        i,
        'You must be in the same voice channel as the active player.'
      )
      return
    }
    const trackIndex = parseInt(i.customId.split('_')[2] || '-1', 10)
    const track = tracks[trackIndex]

    if (track) {
      if (typeof player.queue?.add === 'function') {
        player.queue.add(track)
      }
      const titleValue = String(track.info?.title || track.title || 'Unknown')
      await followupAndAutoDelete(
        i,
        `${thele.search.trackAdded}: **${titleValue.slice(0, 30)}${titleValue.length > 30 ? '...' : ''}**`
      )

      await maybeStartPlayback(player)
    }
  }

  private async handlePlatformSwitch(
    i: SearchInteractionLike,
    ctx: CommandContext,
    query: string,
    tracks: SearchTrackLike[],
    thele: SearchTextLike
  ): Promise<void> {
    const platformKey = i.customId.split('_')[2] as keyof typeof MUSIC_PLATFORMS
    const newPlatform = MUSIC_PLATFORMS[platformKey]
    if (!newPlatform) {
      return
    }

    try {
      const { tracks: newTracks, platform: resolvedPlatform } =
        await this.searchTracks(
          ctx,
          query,
          String(newPlatform.source || ''),
          newPlatform
        )

      if (newTracks.length) {
        tracks.length = 0
        tracks.push(...newTracks)

        const searchContainer = this.createSearchContainer(
          query,
          newTracks,
          resolvedPlatform ?? newPlatform,
          thele
        )
        try {
          await i.editOrReply({
            components: [searchContainer],
            flags: 32768
          })
        } catch (error) {
          console.error('Platform switch preview failed:', error)
          await i.editOrReply(this.createLegacyPreview(query, newTracks, thele))
        }
      } else {
        await followupAndAutoDelete(i, thele.search.noResults)
      }
    } catch (error) {
      console.error(`Platform switch error:`, error)
      await followupAndAutoDelete(i, thele.search.searchError)
    }
  }
}
