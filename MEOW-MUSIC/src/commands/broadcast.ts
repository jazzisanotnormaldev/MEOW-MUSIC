import {
  ActionRow,
  Command,
  type CommandContext,
  createBooleanOption,
  createIntegerOption,
  createStringOption,
  Declare,
  Embed,
  Options,
  StringSelectMenu,
  StringSelectOption
} from 'seyfert'
import { isExpiredInteraction } from '../shared/errorGuard.ts'
import type { PlayerLike } from '../shared/helperTypes.ts'
import {
  cloneResolvedTrack,
  maybeStartPlayback,
  resolveWithFallback
} from '../shared/playback.ts'
import {
  clearAutoplaySuppression,
  stopPlayback,
  suppressAutoplay,
  suppressAutoResume
} from '../shared/playbackIntent.ts'
import { markPlaybackStopped } from '../shared/playbackPersistence.ts'
import { ensurePlayerConnected, getOrCreatePlayer } from '../shared/player.ts'
import { skipMessageFor, skipTrack } from '../shared/skipTrack.ts'
import { clearRadioSeedSession } from '../shared/smartRadio.ts'
import {
  isAutoplayEnabled,
  isTwentyFourSevenEnabled,
  updateGuildSettingsSync
} from '../utils/db_helper.ts'
import { safeDefer } from '../utils/interactions.ts'

const idListFrom = (...values: string[]): Set<string> =>
  new Set(
    values.flatMap((value) =>
      String(value)
        .split(/[\s,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  )

export const CONTROL_GUILD_IDS = idListFrom(
  process.env.BROADCAST_GUILD_IDS ?? '1560287540425261058',
  process.env.GLOBAL_CONTROL_GUILD_IDS ?? ''
)

export const ALLOWED_USER_IDS = idListFrom(
  process.env.BROADCAST_USER_IDS ?? '997531889990639626',
  process.env.GLOBAL_USER_IDS ?? ''
)

const MAX_TARGETS = 5
const MAX_CONTROL_TARGETS = 25
const DEFAULT_MINUTES = 10
const MAX_TIMER_MS = 2_147_000_000
const JOIN_GAP_MS = 1_500
const BROADCAST_SOURCES = ['ytsearch', 'scsearch'] as const
const RESOLVE_TIMEOUT_MS = 12_000
const RESOLVE_TOTAL_TIMEOUT_MS = 22_000
const GUILD_ID_PATTERN = /^\d{17,20}$/

export const parseGlobalTargets = (
  guildOption: string | undefined,
  fallback: readonly string[],
  cap: number
): string[] => {
  const requested = String(guildOption ?? '')
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean)
  const source = requested.length ? requested : [...fallback]
  return [...new Set(source)].slice(0, cap)
}

const VOICE_CHANNEL_TYPES = new Set([2, 13])
const TEXT_CHANNEL_TYPES = new Set([0, 5])

type ChannelLike = {
  id?: string
  type?: number
  guildId?: string
  voiceStates?: { size?: number } | Map<unknown, unknown>
}

type CachedChannels = {
  values?: (guildId?: string) => Iterable<ChannelLike>
  get?: (id: string) => ChannelLike | undefined
}

type CachedGuildLike = {
  id?: string
  name?: string
}

type CacheLike = {
  channels?: CachedChannels
  guilds?: {
    get?: (id: string) => unknown
    values?: () => Iterable<CachedGuildLike> | CachedGuildLike[]
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

const listChannels = (client: unknown, guildId: string): ChannelLike[] => {
  const channels = (client as { cache?: CacheLike } | null)?.cache?.channels
  if (typeof channels?.values !== 'function') return []

  try {
    return [...channels.values(guildId)].filter(
      (channel) => channel && (channel.guildId ?? guildId) === guildId
    )
  } catch {
    return []
  }
}

const countMembers = (channel: ChannelLike): number => {
  const states = channel.voiceStates
  if (!states) return 0
  if (typeof (states as { size?: number }).size === 'number')
    return Number((states as { size?: number }).size)
  if (typeof (states as Map<unknown, unknown>).size === 'number')
    return Number((states as Map<unknown, unknown>).size)
  return 0
}

const pickVoiceChannel = (
  client: unknown,
  guildId: string,
  preferred?: string | null
): string | null => {
  if (preferred) return preferred

  const voiceChannels = listChannels(client, guildId).filter((channel) =>
    VOICE_CHANNEL_TYPES.has(Number(channel.type))
  )
  const occupied = voiceChannels
    .filter((channel) => countMembers(channel) > 0)
    .sort((left, right) => countMembers(right) - countMembers(left))[0]

  return occupied?.id ?? voiceChannels[0]?.id ?? null
}

const pickTextChannel = (
  client: unknown,
  guildId: string,
  preferred?: string | null
): string | null => {
  if (preferred) return preferred

  const textChannels = listChannels(client, guildId).filter((channel) =>
    TEXT_CHANNEL_TYPES.has(Number(channel.type))
  )
  return textChannels[0]?.id ?? null
}

const listCachedGuilds = (client: unknown): CachedGuildLike[] => {
  const guilds = (client as { cache?: CacheLike } | null)?.cache?.guilds
  if (typeof guilds?.values !== 'function') return []

  try {
    const value = guilds.values()
    return Array.isArray(value)
      ? value
      : [...(value as Iterable<CachedGuildLike>)]
  } catch {
    return []
  }
}

const AUTOCOMPLETE_CHOICES = 25
const AUTOCOMPLETE_VALUE_LIMIT = 100
const AUTOCOMPLETE_NAME_LIMIT = 100

const buildGuildChoices = (
  guilds: CachedGuildLike[],
  focused: string
): { name: string; value: string }[] => {
  const trimmed = focused.trim()
  const lastComma = focused.lastIndexOf(',')

  let prefix = ''
  let term = ''

  if (lastComma >= 0) {
    prefix = focused.slice(0, lastComma + 1)
    term = focused
      .slice(lastComma + 1)
      .trim()
      .toLowerCase()
  } else if (GUILD_ID_PATTERN.test(trimmed)) {
    prefix = `${trimmed},`
  } else {
    term = trimmed.toLowerCase()
  }

  const picked = new Set(
    prefix
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  )

  const choices: { name: string; value: string }[] = []
  for (const guild of guilds) {
    if (choices.length >= AUTOCOMPLETE_CHOICES) break

    const id = String(guild?.id ?? '')
    if (!id || picked.has(id)) continue

    const name = String(guild?.name ?? '').trim() || 'Unknown server'
    if (term && !name.toLowerCase().includes(term) && !id.includes(term)) {
      continue
    }

    const value = `${prefix}${id}`
    if (value.length > AUTOCOMPLETE_VALUE_LIMIT) continue

    const label = `${name} · ${id}`
    choices.push({
      name:
        label.length > AUTOCOMPLETE_NAME_LIMIT
          ? `${label.slice(0, AUTOCOMPLETE_NAME_LIMIT - 3)}...`
          : label,
      value
    })
  }

  return choices
}

type BroadcastResult = {
  guildId: string
  status: 'playing' | 'failed'
  detail: string
}

type PanelInteraction = {
  user: { id: string }
  values?: string[]
  deferUpdate?: () => Promise<unknown>
  update?: (body: object) => Promise<unknown>
  editOrReply: (payload: object) => Promise<unknown>
}

type PanelMessageLike = {
  createComponentCollector?: (options: {
    filter: (interaction: PanelInteraction) => boolean
    idle: number
    onStop?: () => void
  }) =>
    | {
        run: (
          customId: string,
          handler: (interaction: PanelInteraction) => void | Promise<void>
        ) => void
        stop?: () => void
      }
    | undefined
  delete?: () => Promise<unknown>
  edit?: (payload: object) => Promise<unknown>
}

const resolveBroadcastTrack = async (
  client: unknown,
  query: string,
  requester: unknown
): Promise<unknown | undefined> => {
  const resolveClient = client as Parameters<
    typeof resolveWithFallback
  >[0]['client']
  const resolveRequester = requester as Parameters<
    typeof resolveWithFallback
  >[0]['requester']

  const attempt = async (preferLyrics: boolean) => {
    const result = await resolveWithFallback({
      client: resolveClient,
      query,
      requester: resolveRequester,
      preferLyrics,
      sources: BROADCAST_SOURCES,
      timeoutMs: RESOLVE_TIMEOUT_MS,
      totalTimeoutMs: RESOLVE_TOTAL_TIMEOUT_MS
    })
    return Array.isArray(result?.tracks) ? result.tracks[0] : undefined
  }

  try {
    const first = await attempt(true)
    if (first) return first
  } catch (error) {
    if ((process.env.NODELINK_TRACE ?? process.env.AQUALINK_TRACE) === 'true') {
      console.warn(
        '[Broadcast] lyrics-first resolve failed:',
        error instanceof Error ? error.message : error
      )
    }
  }

  await new Promise<void>((resolve) => {
    setTimeout(resolve, 800)
  })
  try {
    return await attempt(false)
  } catch (error) {
    throw new Error(
      `could not search that song (${error instanceof Error ? error.message : 'NodeLink did not answer'})`
    )
  }
}

const forceAutoplayOff = (player: PlayerLike): void => {
  try {
    player.setAutoplay?.(false)
  } catch {}
  try {
    ;(
      player as PlayerLike & { isAutoplayEnabled?: boolean }
    ).isAutoplayEnabled = false
  } catch {}
}

type LoopCapablePlayer = PlayerLike & {
  setLoop?: (mode: 'none' | 'track' | 'queue') => unknown
}

const setBroadcastLoop = (player: PlayerLike, enabled: boolean): void => {
  try {
    ;(player as LoopCapablePlayer).setLoop?.(enabled ? 'track' : 'none')
  } catch {}
}

const truncateDetail = (value: string, limit = 140): string =>
  value.length <= limit ? value : `${value.slice(0, limit - 1)}…`

const teardownBroadcastPlayer = (client: unknown, player: PlayerLike) => {
  const guildId = String(player.guildId ?? '')
  if (!guildId || player.destroyed) return
  const voiceChannelId = player.voiceChannel || player._lastVoiceChannel || null

  suppressAutoResume(guildId, 60_000)
  suppressAutoplay(guildId, 60_000)
  forceAutoplayOff(player)

  player.queue?.clear?.()
  setBroadcastLoop(player, false)
  player.stop?.()
  player.destroy?.()

  if (!isTwentyFourSevenEnabled(guildId) || !voiceChannelId) {
    clearAutoplaySuppression(guildId)
    return
  }

  setTimeout(() => {
    try {
      ensurePlayerConnected(
        client as Parameters<typeof ensurePlayerConnected>[0],
        { guildId, voiceChannel: voiceChannelId }
      )
    } catch {}
    setTimeout(() => clearAutoplaySuppression(guildId), 5_000).unref?.()
  }, 3_000).unref?.()
}

const scheduleAutoLeave = (
  client: unknown,
  player: PlayerLike,
  minutes: number
) => {
  const guildId = String(player.guildId ?? '')
  if (!guildId) return

  const durationMs = Math.max(1, minutes) * 60_000

  const runLeave = () => {
    void (async () => {
      try {
        teardownBroadcastPlayer(client, player)
      } catch {}
    })()
  }

  const armLeave = (remainingMs: number) => {
    const timer = setTimeout(
      () => {
        if (remainingMs > MAX_TIMER_MS) {
          armLeave(remainingMs - MAX_TIMER_MS)
          return
        }
        runLeave()
      },
      Math.min(remainingMs, MAX_TIMER_MS)
    )
    timer.unref?.()
  }

  armLeave(durationMs)
}

export type GlobalControlAction =
  | 'status'
  | 'stop'
  | 'leave'
  | 'pause'
  | 'resume'
  | 'skip'
  | 'volume'
  | 'loop'
  | 'autoplay'
  | 'clear'
  | 'shuffle'

const CONTROL_TITLES: Record<GlobalControlAction, string> = {
  status: '🌐 Global Status',
  stop: '⏹️ Global Stop',
  leave: '👋 Global Leave',
  pause: '⏸️ Global Pause',
  resume: '▶️ Global Resume',
  skip: '⏩ Global Skip',
  volume: '🔊 Global Volume',
  loop: '🔁 Global Loop',
  autoplay: '♾️ Global Autoplay',
  clear: '🧹 Global Clear',
  shuffle: '🔀 Global Shuffle'
}

export const runControlAction = async (args: {
  client: unknown
  cache?: CacheLike
  action: GlobalControlAction
  targets: string[]
  volume?: number
  loopMode?: string
  autoplayState?: string
}): Promise<{ title: string; lines: string[] }> => {
  const { client, cache, action, targets } = args
  const playersMap = (
    client as unknown as {
      aqua?: {
        players?: {
          get?: (id: string) => PlayerLike | undefined
        }
      }
    }
  ).aqua?.players
  const getPlayer = (id: string): PlayerLike | undefined =>
    typeof playersMap?.get === 'function' ? playersMap.get(id) : undefined
  const cachedNames = new Map(
    listCachedGuilds(client).map((entry) => [
      String(entry?.id ?? ''),
      String(entry?.name ?? '')
    ])
  )

  const lines: string[] = []
  for (const targetGuildId of targets) {
    if (!GUILD_ID_PATTERN.test(targetGuildId)) {
      lines.push(`❌ \`${targetGuildId}\` — not a valid server ID`)
      continue
    }

    const name = cachedNames.get(targetGuildId)
    const statusLabel = name
      ? `${name} (\`${targetGuildId}\`)`
      : `\`${targetGuildId}\``
    const plainLabel = `\`${targetGuildId}\``
    const existingPlayer = getPlayer(targetGuildId)

    if (action === 'status') {
      let detail: string
      if (!existingPlayer || existingPlayer.destroyed) {
        detail = 'no player'
      } else if (existingPlayer.current) {
        const current = existingPlayer.current as {
          info?: { title?: string; author?: string }
          title?: string
          author?: string
        }
        detail = `${existingPlayer.paused ? '⏸️' : '▶️'} ${truncateDetail(current.info?.title ?? current.title ?? 'Unknown', 60)} — ${truncateDetail(current.info?.author ?? current.author ?? '', 40)}`
      } else {
        detail = existingPlayer.voiceChannel
          ? `idle in <#${existingPlayer.voiceChannel}>`
          : 'idle'
      }
      if (isTwentyFourSevenEnabled(targetGuildId)) detail += ' · 24/7'
      lines.push(`${statusLabel} — ${detail}`)
      continue
    }

    const exists =
      typeof cache?.guilds?.get === 'function'
        ? Boolean(cache.guilds.get(targetGuildId))
        : false
    if (!existingPlayer || existingPlayer.destroyed) {
      lines.push(
        `❌ ${plainLabel} — ${exists ? 'no active player' : 'bot is not in that server'}`
      )
      continue
    }

    try {
      switch (action) {
        case 'stop':
          stopPlayback(existingPlayer, targetGuildId)
          clearRadioSeedSession(targetGuildId)
          markPlaybackStopped(targetGuildId)
          lines.push(`✅ ${plainLabel} — stopped (bot stays connected, idle)`)
          break
        case 'leave':
          teardownBroadcastPlayer(client, existingPlayer)
          clearRadioSeedSession(targetGuildId)
          lines.push(
            `✅ ${plainLabel} — left${
              isTwentyFourSevenEnabled(targetGuildId)
                ? ' (24/7: rejoins idle)'
                : ''
            }`
          )
          break
        case 'pause':
          await existingPlayer.pause?.(true)
          lines.push(`✅ ${plainLabel} — paused`)
          break
        case 'resume':
          await existingPlayer.pause?.(false)
          lines.push(`✅ ${plainLabel} — resumed`)
          break
        case 'skip': {
          const outcome = await skipTrack(
            existingPlayer as Parameters<typeof skipTrack>[0],
            { verifyMs: 1_200, autoplayVerifyMs: 4_000 }
          )
          lines.push(
            `✅ ${plainLabel} — ${truncateDetail(skipMessageFor(outcome), 80)}`
          )
          break
        }
        case 'volume': {
          const volume = args.volume ?? 100
          await existingPlayer.setVolume?.(volume)
          lines.push(`✅ ${plainLabel} — volume ${volume}%`)
          break
        }
        case 'loop': {
          const currentLoop = (existingPlayer as { loop?: unknown }).loop
          const currentMode =
            currentLoop === 'track' || currentLoop === 1
              ? 'track'
              : currentLoop === 'queue' || currentLoop === 2
                ? 'queue'
                : 'none'
          const nextMode =
            args.loopMode === 'none' ||
            args.loopMode === 'track' ||
            args.loopMode === 'queue'
              ? args.loopMode
              : currentMode === 'none'
                ? 'track'
                : currentMode === 'track'
                  ? 'queue'
                  : 'none'
          ;(existingPlayer as LoopCapablePlayer).setLoop?.(
            nextMode as 'none' | 'track' | 'queue'
          )
          lines.push(`✅ ${plainLabel} — loop ${nextMode}`)
          break
        }
        case 'autoplay': {
          const currentState =
            existingPlayer.isAutoplayEnabled ?? isAutoplayEnabled(targetGuildId)
          const nextState =
            args.autoplayState === 'on'
              ? true
              : args.autoplayState === 'off'
                ? false
                : !currentState
          existingPlayer.setAutoplay?.(nextState)
          updateGuildSettingsSync(targetGuildId, {
            autoplayEnabled: nextState
          })
          lines.push(`✅ ${plainLabel} — autoplay ${nextState ? 'ON' : 'OFF'}`)
          break
        }
        case 'clear':
          existingPlayer.queue?.clear?.()
          lines.push(`✅ ${plainLabel} — queue cleared`)
          break
        case 'shuffle': {
          const shuffleQueue = existingPlayer.queue as unknown as {
            shuffle?: () => unknown
          } | null
          if (typeof shuffleQueue?.shuffle !== 'function') {
            lines.push(`❌ ${plainLabel} — shuffle unavailable`)
            break
          }
          shuffleQueue.shuffle()
          lines.push(`✅ ${plainLabel} — queue shuffled`)
          break
        }
      }
    } catch (error) {
      lines.push(
        `❌ ${plainLabel} — ${truncateDetail(error instanceof Error ? error.message : 'unknown error', 80)}`
      )
    }
  }

  return { title: CONTROL_TITLES[action], lines }
}

const options = {
  action: createStringOption({
    description: 'What to do in the target server(s).',
    required: true,
    choices: [
      { name: 'Play a song', value: 'play' },
      { name: 'Control panel (dropdowns)', value: 'panel' },
      { name: 'Status', value: 'status' },
      { name: 'Pause', value: 'pause' },
      { name: 'Resume', value: 'resume' },
      { name: 'Skip', value: 'skip' },
      { name: 'Volume', value: 'volume' },
      { name: 'Loop', value: 'loop' },
      { name: 'Autoplay on/off', value: 'autoplay' },
      { name: 'Clear queue', value: 'clear' },
      { name: 'Shuffle queue', value: 'shuffle' },
      { name: 'Stop playback', value: 'stop' },
      { name: 'Leave voice', value: 'leave' }
    ]
  }),
  query: createStringOption({
    description: 'Song to play (search text or URL). Required for Play.',
    required: false
  }),
  guild: createStringOption({
    description:
      'Target server(s). Pick one, or pick more to add them (comma separated).',
    required: false,
    autocomplete: async (interaction) => {
      try {
        if (
          !interaction.guildId ||
          !CONTROL_GUILD_IDS.has(String(interaction.guildId)) ||
          !ALLOWED_USER_IDS.has(String(interaction.user?.id ?? ''))
        ) {
          return interaction.respond([])
        }

        return interaction.respond(
          buildGuildChoices(
            listCachedGuilds(interaction.client),
            interaction.getInput?.() ?? ''
          )
        )
      } catch {
        return interaction.respond([])
      }
    }
  }),
  minutes: createIntegerOption({
    description: `Leave voice automatically after N minutes (default ${DEFAULT_MINUTES}, no maximum).`,
    required: false,
    min_value: 1
  }),
  loop: createBooleanOption({
    description: 'Loop the song until the leave timer fires.',
    required: false
  }),
  volume: createIntegerOption({
    description: 'Volume 0-200 (volume action).',
    required: false,
    min_value: 0,
    max_value: 200
  }),
  loopmode: createStringOption({
    description: 'Loop mode (loop action; omit to cycle).',
    required: false,
    choices: [
      { name: 'None', value: 'none' },
      { name: 'Song', value: 'track' },
      { name: 'Queue', value: 'queue' }
    ]
  }),
  state: createStringOption({
    description: 'Autoplay state (autoplay action; omit to toggle).',
    required: false,
    choices: [
      { name: 'On', value: 'on' },
      { name: 'Off', value: 'off' }
    ]
  })
}

@Declare({
  name: 'global',
  aliases: ['broadcast'],
  description:
    'Owner only (control server): play, stop, leave, or check status in any server the bot is in.'
})
@Options(options)
export default class GlobalCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    try {
      const guildId = ctx.guildId
      const userId = ctx.interaction.user.id

      if (!guildId || !CONTROL_GUILD_IDS.has(String(guildId))) {
        await ctx.editOrReply({
          content: '❌ This command is not available in this server.',
          flags: 64
        })
        return
      }
      if (!ALLOWED_USER_IDS.has(String(userId))) {
        await ctx.editOrReply({
          content: '❌ This command is not available to you.',
          flags: 64
        })
        return
      }

      const { action, query, guild, minutes, loop, volume, loopmode, state } =
        ctx.options as {
          action: string
          query?: string
          guild?: string
          minutes?: number
          loop?: boolean
          volume?: number
          loopmode?: string
          state?: string
        }

      if (action === 'play' && !query?.trim()) {
        await ctx.editOrReply({
          content: '❌ A song query is required for Play.',
          flags: 64
        })
        return
      }
      if (action === 'volume' && volume === undefined) {
        await ctx.editOrReply({
          content: '❌ A volume (0-200) is required for the Volume action.',
          flags: 64
        })
        return
      }

      const targets = parseGlobalTargets(guild, [String(guildId)], MAX_TARGETS)

      if (!(await safeDefer(ctx, true))) return

      const client = ctx.client as unknown as Parameters<
        typeof getOrCreatePlayer
      >[0]
      const cache = (client as unknown as { cache?: CacheLike }).cache
      const requester = ctx.interaction.user

      const playersMap = (
        client as unknown as {
          aqua?: {
            players?: {
              get?: (id: string) => PlayerLike | undefined
              keys?: () => Iterable<string>
            }
          }
        }
      ).aqua?.players
      const getPlayerForGuild = (id: string): PlayerLike | undefined =>
        typeof playersMap?.get === 'function' ? playersMap.get(id) : undefined
      const playerGuildIds = (): string[] => {
        if (typeof playersMap?.keys !== 'function') return []
        try {
          return [...playersMap.keys()].map(String)
        } catch {
          return []
        }
      }
      const defaultControlTargets = () => [
        ...new Set([String(guildId), ...playerGuildIds()])
      ]

      if (action === 'panel') {
        const guildOptions = listCachedGuilds(client).slice(
          0,
          MAX_CONTROL_TARGETS
        )
        if (!guildOptions.length) {
          await ctx.editOrReply({
            content: '❌ No servers found for the bot.'
          })
          return
        }
        const guildMenu = new StringSelectMenu()
          .setCustomId('ignore_global_guild')
          .setPlaceholder('Pick a server to control…')
        for (const guildEntry of guildOptions) {
          const gid = String(guildEntry?.id ?? '')
          if (!gid) continue
          const guildPlayer = getPlayerForGuild(gid)
          const rawTitle = (
            guildPlayer?.current as { info?: { title?: string } } | undefined
          )?.info?.title
          const currentTitle = guildPlayer?.current
            ? truncateDetail(rawTitle ?? 'Unknown', 80)
            : 'no player'
          const option = new StringSelectOption()
            .setLabel(
              truncateDetail(
                String(guildEntry?.name ?? '').trim() || 'Unknown server',
                100
              )
            )
            .setValue(gid)
            .setDescription(currentTitle)
          guildMenu.addOption(option)
        }

        const panelMessage = (await ctx.editOrReply(
          {
            embeds: [
              new Embed()
                .setColor(0x100e09)
                .setTitle('🌐 Global Panel')
                .setDescription(
                  'Pick a server, then pick an action. Play a song with `/global action:Play` + query.'
                )
            ],
            components: [new ActionRow().addComponents(guildMenu)]
          },
          true
        )) as unknown as PanelMessageLike

        const collector = panelMessage.createComponentCollector?.({
          filter: (i: PanelInteraction) =>
            String(i.user?.id ?? '') === String(userId),
          idle: 60_000,
          onStop: () => {
            void panelMessage
              .delete?.()
              .catch(() =>
                panelMessage.edit?.({ components: [] }).catch(() => {})
              )
          }
        })
        if (!collector) return

        collector.run('ignore_global_guild', async (rawInteraction) => {
          const interaction = rawInteraction as PanelInteraction
          const pickedGuildId = interaction.values?.[0]
          if (!pickedGuildId) return
          const actionMenu = new StringSelectMenu()
            .setCustomId(`ignore_global_action:${pickedGuildId}`)
            .setPlaceholder('Pick an action…')
          for (const [value, label] of [
            ['status', '📊 Status'],
            ['pause', '⏸️ Pause'],
            ['resume', '▶️ Resume'],
            ['skip', '⏭️ Skip'],
            ['shuffle', '🔀 Shuffle'],
            ['clear', '🧹 Clear queue'],
            ['stop', '⏹️ Stop'],
            ['leave', '👋 Leave voice']
          ] as const) {
            actionMenu.addOption(
              new StringSelectOption().setLabel(label).setValue(value)
            )
          }
          collector.run(
            `ignore_global_action:${pickedGuildId}`,
            async (rawActionInteraction) => {
              const actionInteraction = rawActionInteraction as PanelInteraction
              const pickedAction = actionInteraction.values?.[0] as
                | GlobalControlAction
                | undefined
              if (!pickedAction) return
              try {
                await actionInteraction.deferUpdate?.()
              } catch {
                return
              }
              const { title, lines } = await runControlAction({
                client,
                cache,
                action: pickedAction,
                targets: [pickedGuildId]
              })
              const embed = new Embed()
                .setColor(0x100e09)
                .setTitle(title)
                .setDescription(lines.join('\n') || 'No targets.')
                .setFooter({ text: `MEOW MUSIC · ${lines.length} target(s)` })
              await (
                actionInteraction.update?.({ embeds: [embed] }) ??
                actionInteraction.editOrReply({ embeds: [embed] })
              ).catch(() => {})
              collector.stop?.()
            }
          )

          try {
            await interaction.deferUpdate?.()
          } catch {
            return
          }
          await (
            interaction.update?.({
              embeds: [
                new Embed()
                  .setColor(0x100e09)
                  .setTitle('🌐 Global Panel')
                  .setDescription(
                    `Server: \`${pickedGuildId}\` — now pick an action.`
                  )
              ],
              components: [new ActionRow().addComponents(actionMenu)]
            }) ??
            interaction.editOrReply({
              embeds: [
                new Embed()
                  .setColor(0x100e09)
                  .setTitle('🌐 Global Panel')
                  .setDescription(
                    `Server: \`${pickedGuildId}\` — now pick an action.`
                  )
              ],
              components: [new ActionRow().addComponents(actionMenu)]
            })
          ).catch(() => {})
        })
        return
      }

      if (action !== 'play') {
        const controlTargets = parseGlobalTargets(
          guild,
          defaultControlTargets(),
          MAX_CONTROL_TARGETS
        )
        const { title, lines } = await runControlAction({
          client,
          cache,
          action: action as GlobalControlAction,
          targets: controlTargets,
          volume,
          loopMode: loopmode,
          autoplayState: state
        })
        const embed = new Embed()
          .setColor(0x100e09)
          .setTitle(title)
          .setDescription(
            lines.length
              ? lines.join('\n')
              : action === 'status'
                ? 'No guilds with players.'
                : 'No targets.'
          )
          .setFooter({ text: `MEOW MUSIC · ${lines.length} target(s)` })
        await ctx.editOrReply({ embeds: [embed] })
        return
      }

      const results: BroadcastResult[] = []

      let resolvedTrack: unknown
      let resolveError: string | null = null
      try {
        resolvedTrack = await resolveBroadcastTrack(
          client,
          query as string,
          requester
        )
      } catch (error) {
        resolveError =
          error instanceof Error ? error.message : 'could not search that song'
      }

      if (!resolvedTrack) {
        const description = resolveError ?? 'nothing found for that query'
        await ctx.editOrReply({
          embeds: [
            new Embed()
              .setColor(0x100e09)
              .setTitle('🌐 Global Play')
              .setDescription(
                `**Query:** ${query}\n❌ ${truncateDetail(description)}`
              )
              .setFooter({ text: 'MEOW MUSIC · 0 target(s)' })
          ]
        })
        return
      }

      for (const [index, targetGuildId] of targets.entries()) {
        if (index > 0) await sleep(JOIN_GAP_MS)

        if (!GUILD_ID_PATTERN.test(targetGuildId)) {
          results.push({
            guildId: targetGuildId,
            status: 'failed',
            detail: 'not a valid server ID'
          })
          continue
        }

        const exists =
          typeof cache?.guilds?.get === 'function'
            ? Boolean(cache.guilds.get(targetGuildId))
            : false
        if (!exists) {
          results.push({
            guildId: targetGuildId,
            status: 'failed',
            detail: 'bot is not in that server'
          })
          continue
        }

        const players = (
          client as unknown as {
            aqua?: { players?: { get?: (id: string) => PlayerLike } }
          }
        ).aqua?.players
        const existing =
          typeof players?.get === 'function'
            ? players.get(targetGuildId)
            : undefined

        const setting = isTwentyFourSevenEnabled(targetGuildId)
        const voiceChannelId = pickVoiceChannel(
          client,
          targetGuildId,
          existing?.voiceChannel ?? null
        )
        if (!voiceChannelId) {
          results.push({
            guildId: targetGuildId,
            status: 'failed',
            detail: 'no voice channel found'
          })
          continue
        }

        try {
          const track = cloneResolvedTrack(resolvedTrack)

          const textChannelId = pickTextChannel(
            client,
            targetGuildId,
            existing?.textChannel ?? null
          )

          const player = getOrCreatePlayer(client, {
            guildId: targetGuildId,
            voiceChannel: voiceChannelId,
            textChannel: textChannelId
          })
          if (!player) {
            results.push({
              guildId: targetGuildId,
              status: 'failed',
              detail: 'could not create a player'
            })
            continue
          }

          const minutesToRun = minutes ?? DEFAULT_MINUTES

          const windowMs = minutesToRun * 60_000 + 120_000

          const busy = Boolean(
            player.playing || player.paused || player.current
          )

          if (busy) {
            if (typeof player.play !== 'function') {
              results.push({
                guildId: targetGuildId,
                status: 'failed',
                detail: 'player cannot replace the current track'
              })
              continue
            }

            suppressAutoplay(targetGuildId, windowMs)
            suppressAutoResume(targetGuildId, windowMs)
            forceAutoplayOff(player)

            try {
              player.queue?.clear?.()
            } catch {}

            setBroadcastLoop(player, loop === true)

            await (player.play as (track: unknown) => Promise<unknown>).call(
              player,
              track
            )
          } else {
            if (typeof player.queue?.add === 'function') {
              ;(player.queue.add as (track: unknown) => unknown)(track)
            }
            const started = await maybeStartPlayback(player)
            if (!started) {
              results.push({
                guildId: targetGuildId,
                status: 'failed',
                detail: 'playback did not start (missing Connect/Speak?)'
              })
              continue
            }

            setBroadcastLoop(player, loop === true)

            suppressAutoplay(targetGuildId, windowMs)
            suppressAutoResume(targetGuildId, windowMs)
            forceAutoplayOff(player)
          }

          scheduleAutoLeave(client, player, minutesToRun)
          const runtime = loop
            ? `loops until ${minutesToRun}m`
            : `leaves after ${minutesToRun}m`
          results.push({
            guildId: targetGuildId,
            status: 'playing',
            detail: setting ? `24/7: ${runtime}, then rejoins idle` : runtime
          })
        } catch (error) {
          results.push({
            guildId: targetGuildId,
            status: 'failed',
            detail: error instanceof Error ? error.message : 'unknown error'
          })
        }
      }

      const icon = { playing: '▶️', failed: '❌' } as const
      const lines = results.map(
        (result) =>
          `${icon[result.status]} \`${result.guildId}\` — ${result.detail}`
      )

      const embed = new Embed()
        .setColor(0x100e09)
        .setTitle('📡 Broadcast')
        .setDescription(
          [`**Query:** ${query}`, ...lines].filter(Boolean).join('\n')
        )
        .setFooter({ text: `MEOW MUSIC · ${results.length} target(s)` })

      await ctx.editOrReply({ embeds: [embed] })
    } catch (error: unknown) {
      if (isExpiredInteraction(error)) return
      console.error('[global] failed:', error)
    }
  }
}
