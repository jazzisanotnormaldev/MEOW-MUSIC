import { createEvent } from 'seyfert'
import {
  cleanupKaraokeSession,
  getKaraokeStageChannelId,
  moveKaraokeSession,
  noteKaraokeVoiceMove
} from '../commands/karaoke.ts'
import type {
  AquaClientLike,
  PlayerLike,
  TrackLike
} from '../shared/helperTypes.ts'
import {
  createNowPlayingContainer,
  getNextTrack,
  getQueueDuration,
  moveNowPlayingCard,
  refreshNowPlaying
} from '../shared/nowPlaying.ts'
import {
  getNpNotifyEnabled,
  setNpNotifyEnabled
} from '../shared/nowPlayingNotify.ts'
import { isSuperuser } from '../shared/permissions.ts'
import {
  ensurePlayerForVoice,
  getPlayerVoiceChannelId,
  maybeStartPlayback,
  resolveAndQueue,
  resolveWithFallback
} from '../shared/playback.ts'
import {
  clearAutoplaySuppression,
  stopPlayback,
  suppressAutoResume
} from '../shared/playbackIntent.ts'
import { markPlaybackStopped } from '../shared/playbackPersistence.ts'
import { recallPlayer, rememberPlayer } from '../shared/player.ts'
import { clampSeekTarget } from '../shared/playerControls.ts'
import {
  type JumpablePlayer,
  performQueueJump,
  resolveJumpTarget
} from '../shared/queueJump.ts'
import { skipMessageFor, skipTrack } from '../shared/skipTrack.ts'
import { clearRadioSeedSession } from '../shared/smartRadio.ts'
import { formatDuration, parseSeekPosition } from '../shared/utils.ts'
import {
  disable247Sync,
  isAutoplayEnabled,
  isTwentyFourSevenEnabled,
  updateGuildSettingsSync
} from '../utils/db_helper.ts'
import { getMemberVoiceState } from '../utils/interactions.ts'
import { refresh247Cache } from './voiceStateUpdate.ts'

const DEFAULT_PREFIX = '!'
const MAX_TRACKS_TO_SHOW = 10
const PROCESSED_LIMIT = 300

const processedMessages = new Set<string>()

const markProcessed = (messageId: string): boolean => {
  if (processedMessages.has(messageId)) return false
  processedMessages.add(messageId)
  if (processedMessages.size > PROCESSED_LIMIT) {
    const oldest = processedMessages.values().next().value
    if (oldest) processedMessages.delete(oldest)
  }
  return true
}

const getPrefixes = (): string[] => {
  const custom = String(process.env.PREFIX ?? '').trim()
  const list = custom ? [custom, '!', 'meow '] : [DEFAULT_PREFIX, 'meow ']
  return [...new Set(list)].filter(Boolean)
}

type MessageLike = {
  id: string
  content: string
  guildId?: string | null
  channelId: string
  author: { id: string; username?: string | null; bot?: boolean }
  member?: unknown
  reply: (body: Record<string, unknown>) => Promise<unknown>
}

type PrefixClient = AquaClientLike & {
  aqua: AquaClientLike['aqua'] & {
    players: { get: (guildId: string) => PlayerLike | undefined }
  }
}

const parseCommand = (
  content: string
): { command: string; args: string[] } | null => {
  const trimmed = content.trim()
  const prefix = getPrefixes()
    .sort((a, b) => b.length - a.length)
    .find((candidate) =>
      trimmed.toLowerCase().startsWith(candidate.toLowerCase())
    )
  if (!prefix) return null

  const body = trimmed.slice(prefix.length).trim()
  if (!body) return null

  const [command = '', ...args] = body.split(/\s+/)
  return { command: command.toLowerCase(), args }
}

const reply = (
  message: MessageLike,
  content: string,
  options?: { keep?: boolean }
) =>
  message
    .reply({ content, allowedMentions: { repliedUser: false } })
    .then((sent) => {
      if (options?.keep) return sent
      const deletable = sent as { delete?: () => Promise<unknown> } | undefined
      if (typeof deletable?.delete !== 'function') return sent
      const timer = setTimeout(() => {
        void Promise.resolve(deletable.delete?.()).catch(() => {})
      }, 3_000)
      timer.unref?.()
      return sent
    })
    .catch(() => undefined)

const getGuildPlayer = (client: PrefixClient, guildId: string) => {
  try {
    const live = client.aqua?.players?.get?.(guildId)
    if (live) return live
  } catch {}
  return recallPlayer(guildId)
}

const syncCard = async (
  player: PlayerLike | undefined,
  client: PrefixClient,
  channelId: string
): Promise<void> => {
  if (!player || player.destroyed) return
  if (player.textChannel !== channelId) player.textChannel = channelId
  if (!player.current) return
  await refreshNowPlaying(
    player,
    client as unknown as Parameters<typeof refreshNowPlaying>[1]
  ).catch(() => false)
}

const buildVoiceContext = (message: MessageLike, client: PrefixClient) => ({
  guildId: message.guildId,
  channelId: message.channelId,
  member: message.member as never,
  author: message.author,
  user: message.author,
  client
})

const runPlay = async (
  message: MessageLike,
  client: PrefixClient,
  args: string[]
) => {
  const query = args.join(' ').trim()
  if (!query) return reply(message, '❌ Usage: `!play <song or URL>`')

  let player: PlayerLike | null = null
  try {
    player = await ensurePlayerForVoice(
      buildVoiceContext(message, client) as never,
      message.channelId
    )
  } catch (error) {
    return reply(
      message,
      error instanceof Error ? `❌ ${error.message}` : '❌ Voice join failed.'
    )
  }

  if (!player) {
    return reply(message, '❌ Join a voice channel first.')
  }

  if (player.textChannel !== message.channelId) {
    player.textChannel = message.channelId
  }

  let queuedMessage = ''
  try {
    const { added, loadType } = await resolveAndQueue({
      client,
      player,
      query,
      requester: message.author,
      preferLyrics: true
    })

    if (!added.length) {
      return reply(message, '❌ No tracks found for that query.')
    }

    const first = added[0] as TrackLike | undefined
    const title = String(first?.info?.title ?? first?.title ?? 'Track')
    const prefixText =
      loadType === 'playlist'
        ? `✅ Queued **${added.length}** tracks from playlist`
        : '✅ Added'

    queuedMessage = `${prefixText} **${title}** to the queue.`
  } catch (error) {
    console.error('[prefix] play failed:', error)
    await reply(message, '❌ Failed to resolve that track.')
    return
  }

  await reply(message, queuedMessage)
  void (async () => {
    try {
      await maybeStartPlayback(player)
    } catch (error) {
      console.error('[prefix] playback start failed:', error)
    }
    await syncCard(player, client, message.channelId)
  })()
}

type ForcePlayable = {
  queue?: {
    clear?: () => unknown
    size?: number
  }
  play?: (track?: unknown) => Promise<unknown> | unknown
  destroyed?: boolean
}

const FORCE_PLAY_COMMANDS = new Set([
  'forceplay',
  'playforce',
  'force',
  'pf',
  'fp'
])

const runPlayForce = async (
  message: MessageLike,
  client: PrefixClient,
  args: string[]
) => {
  const query = args.join(' ').trim()
  if (!query)
    return reply(
      message,
      '❌ Usage: `!forceplay <song or URL>` (alias: `!playforce`)'
    )

  let player: PlayerLike | null = null
  try {
    player = await ensurePlayerForVoice(
      buildVoiceContext(message, client) as never,
      message.channelId
    )
  } catch (error) {
    return reply(
      message,
      error instanceof Error ? `❌ ${error.message}` : '❌ Voice join failed.'
    )
  }

  if (!player) return reply(message, '❌ Join a voice channel first.')
  player.textChannel = message.channelId
  rememberPlayer(message.guildId, player)

  let track: TrackLike | undefined
  try {
    const result = await resolveWithFallback({
      client,
      query,
      requester: message.author,
      preferLyrics: true
    })
    const tracks = (
      Array.isArray(result.tracks) ? result.tracks : []
    ) as TrackLike[]
    track = tracks[0]
  } catch (error) {
    console.error('[prefix] playforce resolve failed:', error)
    return reply(message, '❌ Failed to resolve that track.')
  }

  if (!track) return reply(message, '❌ No tracks found for that query.')

  const title = String(track.info?.title ?? track.title ?? 'Track')
  const forceable = player as unknown as ForcePlayable
  let cleared = 0

  try {
    cleared = Number(forceable.queue?.size ?? 0)
    forceable.queue?.clear?.()
    await forceable.play?.(track)
  } catch (error) {
    console.error('[prefix] playforce failed:', error)
    return reply(message, '❌ Failed to force-play that track.')
  }

  await reply(
    message,
    `⚡ **Force playing** \`${title}\` — cleared **${cleared}** queued track${
      cleared === 1 ? '' : 's'
    }.`
  )

  void syncCard(player, client, message.channelId).catch(() => {})
}

const runControl = async (
  message: MessageLike,
  client: PrefixClient,
  command: string,
  args: string[]
): Promise<boolean> => {
  const guildId = message.guildId
  if (!guildId) return false

  const player = getGuildPlayer(client, guildId)

  if (command === 'join') {
    try {
      const joined = await ensurePlayerForVoice(
        buildVoiceContext(message, client) as never,
        message.channelId
      )
      if (joined) {
        joined.textChannel = message.channelId
        rememberPlayer(guildId, joined)
      }
      await reply(
        message,
        joined
          ? `✅ Connected to <#${joined.voiceChannel}>.`
          : '❌ Join a voice channel first.'
      )
    } catch (error) {
      await reply(
        message,
        error instanceof Error ? `❌ ${error.message}` : '❌ Voice join failed.'
      )
    }
    return true
  }

  if (command === 'ping') {
    await reply(message, '🏓 Pong!')
    return true
  }

  if (command === 'npnotify') {
    const arg = (args[0] ?? '').toLowerCase()
    if (arg === 'on' || arg === 'off') {
      const enabled = setNpNotifyEnabled(
        guildId,
        message.author.id,
        arg === 'on'
      )
      await reply(
        message,
        enabled
          ? '🔔 Now-playing pings are **ON** for you in this server.'
          : '🔕 Now-playing pings are **OFF** for you in this server.'
      )
    } else if (!arg) {
      const enabled = getNpNotifyEnabled(guildId, message.author.id)
      await reply(
        message,
        enabled
          ? '🔔 Now-playing pings are **ON** for you. Use `!npnotify off` to turn them off.'
          : '🔕 Now-playing pings are **OFF** for you. Use `!npnotify on` to turn them on.'
      )
    } else {
      await reply(message, '❌ Usage: `!npnotify on|off`')
    }
    return true
  }

  if (command === 'autoplay') {
    const current = player?.isAutoplayEnabled ?? isAutoplayEnabled(guildId)
    const next = !current
    try {
      player?.setAutoplay?.(next)
      updateGuildSettingsSync(guildId, { autoplayEnabled: next })
      await reply(message, `♾️ Autoplay is now **${next ? 'ON' : 'OFF'}**.`)
      void syncCard(player, client, message.channelId).catch(() => {})
    } catch (error) {
      console.error('[prefix] autoplay failed:', error)
      await reply(message, '❌ Failed to toggle autoplay.')
    }
    return true
  }

  if (command === '247') {
    const enabled = !isTwentyFourSevenEnabled(guildId)
    try {
      if (enabled) {
        updateGuildSettingsSync(guildId, {
          twentyFourSevenEnabled: true,
          voiceChannelId: String(player?.voiceChannel ?? ''),
          textChannelId: message.channelId
        })
      } else {
        disable247Sync(guildId, 'disabled via prefix command')
      }
      await reply(message, `🔁 24/7 is now **${enabled ? 'ON' : 'OFF'}**.`)
    } catch (error) {
      console.error('[prefix] 247 failed:', error)
      await reply(message, '❌ Failed to update 24/7.')
    }
    return true
  }

  if (command === 'movehere') {
    if (!player || player.destroyed) {
      await reply(
        message,
        '❌ There is no active player to move. Run `!join` first.'
      )
      return true
    }

    const memberVoice = await getMemberVoiceState(
      buildVoiceContext(message, client) as never
    ).catch(() => null)
    const targetChannelId = memberVoice?.channelId ?? null
    if (!targetChannelId) {
      await reply(
        message,
        '❌ Join a voice channel first — `!movehere` moves me to your channel.'
      )
      return true
    }

    const currentChannelId = getPlayerVoiceChannelId(player)
    if (targetChannelId === currentChannelId && player.connected) {
      await reply(
        message,
        `✅ I am already connected to <#${targetChannelId}>.`
      )
      return true
    }

    if (typeof player.connect !== 'function') {
      await reply(
        message,
        '❌ The player cannot change voice channels right now.'
      )
      return true
    }

    noteKaraokeVoiceMove(guildId)

    try {
      await player.connect({
        guildId,
        voiceChannel: targetChannelId,
        deaf: player.deaf ?? true,
        mute: player.mute ?? false
      })
    } catch (error) {
      console.error('[prefix] movehere failed:', error)
      await reply(
        message,
        '❌ I could not move to that channel. Check that I have **View Channel** and **Connect** permission there.'
      )
      return true
    }

    rememberPlayer(guildId, player)

    try {
      if (isTwentyFourSevenEnabled(guildId)) {
        updateGuildSettingsSync(guildId, { voiceChannelId: targetChannelId })
        refresh247Cache()
      }
    } catch (error) {
      console.error('[prefix] movehere 24/7 persist failed:', error)
    }

    const sameChannel = targetChannelId === currentChannelId
    const cardChannelId =
      (player.nowPlayingMessage as { channelId?: string } | null | undefined)
        ?.channelId ??
      player.textChannel ??
      null
    const cardFollows = !!currentChannelId && cardChannelId === currentChannelId

    let cardMoved = false
    if (!sameChannel && cardFollows) {
      cardMoved = await moveNowPlayingCard(
        player,
        client as unknown as Parameters<typeof moveNowPlayingCard>[1],
        targetChannelId
      ).catch(() => false)
    }

    const karaokeChannelId = getKaraokeStageChannelId(guildId)
    const karaokeFollows =
      !!currentChannelId && karaokeChannelId === currentChannelId
    const karaoke =
      !sameChannel && karaokeFollows
        ? await moveKaraokeSession(
            guildId,
            targetChannelId,
            client as unknown as Parameters<typeof moveKaraokeSession>[2]
          ).catch(() => 'cannot-move' as const)
        : null

    const follow: string[] = []
    if (cardMoved) follow.push('The player card moved with it.')
    else if (cardFollows && !sameChannel)
      follow.push('The player card stayed in the old channel.')
    if (karaoke === 'moved') follow.push('Karaoke moved with it.')
    else if (karaoke === 'cannot-move')
      follow.push('Karaoke stayed in the old channel.')

    const detail = sameChannel
      ? `✅ Reconnected to <#${targetChannelId}>.`
      : `✅ Moved to <#${targetChannelId}>.`
    await reply(
      message,
      [detail, ...follow, 'Queue and playback are unchanged.'].join(' ')
    )
    return true
  }

  if (!player) {
    if (
      [
        'pause',
        'resume',
        'skip',
        'stop',
        'jump',
        'np',
        'nowplaying',
        'queue',
        'leave',
        'disconnect',
        'destroy',
        'destory'
      ].includes(command)
    ) {
      await reply(message, '❌ No active player in this server.')
      return true
    }
    return false
  }

  switch (command) {
    case 'pause':
      await player.pause?.(true)
      await reply(message, '⏸️ Paused playback.')
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    case 'resume':
      await player.pause?.(false)
      await reply(message, '▶️ Resumed playback.')
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    case 'skip': {
      const outcome = await skipTrack(player)
      await reply(message, skipMessageFor(outcome))
      return true
    }
    case 'stop':
      stopPlayback(player, message.guildId)
      if (message.guildId) clearRadioSeedSession(message.guildId)
      markPlaybackStopped(message.guildId)
      if (message.guildId)
        await cleanupKaraokeSession(message.guildId, 'stopped').catch(() => {})
      await reply(message, '⏹️ Stopped playback.')
      return true
    case 'leave':
    case 'disconnect':
    case 'destroy':
    case 'destory':
      suppressAutoResume(message.guildId, 120_000)
      if (message.guildId) clearRadioSeedSession(message.guildId)
      markPlaybackStopped(message.guildId)
      player.destroy?.()
      if (message.guildId)
        await cleanupKaraokeSession(message.guildId, 'stopped').catch(() => {})
      await reply(message, '👋 Left the voice channel.')
      return true
    case 'vol':
    case 'volume': {
      const value = Number(args[0])
      if (!Number.isFinite(value)) {
        await reply(message, `🔊 Volume is **${player.volume ?? 0}%**.`)
        return true
      }
      const clamped = Math.max(1, Math.min(200, Math.round(value)))
      await player.setVolume?.(clamped)
      await reply(message, `🔊 Volume set to **${clamped}%**.`)
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    }
    case 'loop': {
      const mode = (args[0] || 'none').toLowerCase()
      const normalized =
        mode === 'track' ? 'track' : mode === 'queue' ? 'queue' : 'none'
      ;(player as unknown as { setLoop?: (mode: string) => unknown }).setLoop?.(
        normalized
      )
      await reply(message, `🔁 Loop mode: **${normalized}**.`)
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    }
    case 'shuffle':
      ;(
        player.queue as unknown as { shuffle?: () => unknown } | undefined
      )?.shuffle?.()
      await reply(message, '🔀 Queue shuffled.')
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    case 'seek': {
      const requested = parseSeekPosition(args[0], args[1])
      if (requested === null) {
        await reply(
          message,
          '❌ Usage: `!seek <mins> [secs]` or `!seek 20s` — `!seek 2 20` is 2 min 20 s, `!seek 1` is 1 min.'
        )
        return true
      }
      const target = clampSeekTarget(player as PlayerLike, requested)
      ;(player as unknown as { seek?: (ms: number) => unknown }).seek?.(target)
      await reply(message, `⏩ Seeked to **${formatDuration(target)}**.`)
      void syncCard(player, client, message.channelId).catch(() => {})
      return true
    }
    case 'jump': {
      try {
        const jumpPlayer = player as unknown as JumpablePlayer
        const joined = args.join(' ').trim()
        const position =
          args.length === 1 && /^-?\d+$/.test(args[0] ?? '')
            ? Number.parseInt(args[0] as string, 10)
            : undefined
        const target = resolveJumpTarget(jumpPlayer, {
          ...(position !== undefined ? { position } : {}),
          ...(position === undefined && joined ? { name: joined } : {})
        })

        switch (target.kind) {
          case 'empty':
            await reply(message, '❌ No songs in queue.')
            return true
          case 'no-input':
            await reply(
              message,
              '❌ Usage: `!jump <position|song name>` — e.g. `!jump 3` or `!jump hello`.'
            )
            return true
          case 'invalid-position':
            await reply(
              message,
              `❌ Position must be between 1 and ${target.max}.`
            )
            return true
          case 'not-found':
            await reply(
              message,
              `❌ Couldn't find "${target.name}" in the queue.`
            )
            return true
          case 'already-playing':
            await reply(message, `❌ "${target.name}" is already playing.`)
            return true
          case 'jump': {
            if (!(await performQueueJump(jumpPlayer, target.index))) {
              await reply(
                message,
                '⏳ NodeLink is not responding — playback will resume automatically.'
              )
              return true
            }
            clearAutoplaySuppression(message.guildId)
            suppressAutoResume(message.guildId, 5_000)
            await reply(
              message,
              target.title
                ? `⏩ Jumped to song "${target.title}".`
                : `⏩ Jumped to song ${target.position}.`
            )
            void syncCard(player, client, message.channelId).catch(() => {})
            return true
          }
        }
      } catch (error) {
        console.error('[prefix] jump failed:', error)
        await reply(message, '❌ An error occurred while jumping to the song.')
        return true
      }
      return true
    }
    case 'queue': {
      const tracks = (player.queue?.toArray?.() ?? []) as TrackLike[]
      if (!tracks.length) {
        await reply(message, '📭 The queue is empty.')
        return true
      }
      const lines = tracks.slice(0, MAX_TRACKS_TO_SHOW).map((track, index) => {
        const title = String(track.info?.title ?? track.title ?? 'Unknown')
        return `${index + 1}. ${title}`
      })
      const more =
        tracks.length > MAX_TRACKS_TO_SHOW
          ? `\n…and ${tracks.length - MAX_TRACKS_TO_SHOW} more`
          : ''
      await reply(
        message,
        `🐈 **Queue · ${tracks.length} tracks**\n${lines.join('\n')}${more}`,
        { keep: true }
      )
      return true
    }
    case 'np':
    case 'nowplaying': {
      const track = player.current
      if (!track) {
        await reply(message, '❌ Nothing is playing right now.')
        return true
      }
      player.textChannel = message.channelId
      const next = getNextTrack(player.queue)
      const container = createNowPlayingContainer({
        position: player.position,
        volume: player.volume,
        loop: player.loop,
        queueLength: player.queue?.size ?? 0,
        queueDuration: getQueueDuration(player.queue),
        title: track.info?.title ?? track.title,
        uri: track.info?.uri ?? track.uri,
        length: track.info?.length ?? track.length,
        artist: track.info?.author ?? track.author,
        requesterName:
          (track.requester as { username?: string } | undefined)?.username ??
          'Unknown',
        artworkUrl: track.info?.artworkUrl ?? track.thumbnail ?? '',
        paused: player.paused === true,
        autoplay: player.isAutoplayEnabled === true,
        nextTitle: next?.info?.title ?? next?.title,
        nextUri: next?.info?.uri ?? next?.uri,
        nextArtist: next?.info?.author ?? next?.author
      })
      await message
        .reply({ components: [container], flags: 4096 | 32768 })
        .catch(() => undefined)
      return true
    }
    default:
      return false
  }
}

const HELP_TEXT = [
  '🐈 **MEOW MUSIC · prefix commands**',
  '`!play <song|url>` · `!pause` · `!resume` · `!skip` · `!stop`',
  '`!join` · `!movehere` · `!leave` · `!destroy` · `!queue` · `!np` · `!vol <1-200>`',
  '`!loop <off|track|queue>` · `!shuffle` · `!seek <mins> [secs]` or `20s` · `!jump <position|song>`',
  '`!autoplay` · `!247` · `!ping` · `!npnotify on|off`',
  '`!forceplay <song|url>` · ⚡ owner only · clears the queue'
].join('\n')

export default createEvent({
  data: { name: 'messageCreate', once: false },
  run: async (message, client) => {
    try {
      const msg = message as unknown as MessageLike
      if (!msg?.content || !msg.author?.id || msg.author.bot) return
      if (!msg.guildId) return

      if (!isSuperuser(msg.author.id)) return

      const parsed = parseCommand(msg.content)
      if (!parsed) return

      if (!markProcessed(String(msg.id))) return

      const prefixClient = client as unknown as PrefixClient
      const { command, args } = parsed

      if (command === 'help' || command === 'commands') {
        await reply(msg, HELP_TEXT, { keep: true })
        return
      }

      if (command === 'play' || command === 'p') {
        await runPlay(msg, prefixClient, args)
        return
      }

      if (FORCE_PLAY_COMMANDS.has(command)) {
        await runPlayForce(msg, prefixClient, args)
        return
      }

      const handled = await runControl(msg, prefixClient, command, args)
      if (!handled) {
        await reply(msg, `❌ Unknown command \`${command}\`. Try \`!help\`.`)
      }
    } catch (error) {
      console.error('[prefix] handler error:', error)
    }
  }
})
