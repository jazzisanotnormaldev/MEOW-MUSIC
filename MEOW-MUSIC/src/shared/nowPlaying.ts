import {
  ActionRow,
  Button,
  ButtonStyle,
  Container,
  Section,
  Separator,
  Spacing,
  TextDisplay,
  Thumbnail
} from 'seyfert'
import { MUSIC_PLATFORMS, PLAYBACK_E } from './emojis.ts'
import type {
  AvatarClientLike,
  EditableMessageLike,
  PlayerLike,
  QueueLike,
  TrackLike
} from './helperTypes.ts'
import { rememberNowPlayingPointer } from './nowPlayingPointer.ts'
import {
  getRadioPrefs,
  type RadioPreferenceState,
  trackRadioPreference
} from './smartRadio.ts'

const MAX_TITLE_LENGTH = 70
const MAX_ARTIST_LENGTH = 46
const MAX_REQUESTER_LENGTH = 26
const FLAGS_UPDATE = 36864
const PROGRESS_SEGMENTS = 12

const MARKDOWN_ESCAPE_RE = /([\\*_~`|>])/g

export const getQueueLength = (queue?: QueueLike<TrackLike> | null) =>
  queue?.size ?? queue?.length ?? 0

export const formatTime = (ms: number | undefined) => {
  const s = Math.floor((ms || 0) / 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

const formatClock = (ms: number | undefined) => {
  const total = Math.max(0, Math.floor((ms || 0) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

export const truncateText = (
  text: string | undefined,
  maxLength = MAX_TITLE_LENGTH
) => {
  if (!text) return ''
  if (text.length <= maxLength) return text

  const processed = String(text)
    .replace(/[^\w\s\-_.]/g, '')
    .trim()
  if (processed.length <= maxLength) return processed
  return `${processed.slice(0, maxLength - 3).trimEnd()}...`
}

const safeInline = (text: string | undefined, maxLength: number) => {
  const singleLine = String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[[\]<>]/g, '')
    .replace(/@(everyone|here)/gi, '@\u200B$1')
    .replace(MARKDOWN_ESCAPE_RE, '\\$1')
    .trim()
  if (!singleLine) return ''
  if (singleLine.length <= maxLength) return singleLine
  return `${singleLine.slice(0, maxLength - 1).trimEnd()}…`
}

const safeUrl = (value: string | undefined) => {
  const url = String(value ?? '').trim()
  return /^https?:\/\//i.test(url) ? url : ''
}

export const getPlatform = (uri: string | undefined) => {
  if (!uri) return MUSIC_PLATFORMS.youtube

  const value = uri.toLowerCase()
  if (value.includes('soundcloud')) return MUSIC_PLATFORMS.soundcloud
  if (value.includes('spotify')) return MUSIC_PLATFORMS.spotify
  if (value.includes('deezer')) return MUSIC_PLATFORMS.deezer
  if (value.includes('youtu')) return MUSIC_PLATFORMS.youtube
  return MUSIC_PLATFORMS.youtube
}

export type LoopMode = 'none' | 'track' | 'queue'

export const normalizeLoop = (loop: unknown): LoopMode => {
  if (loop === 1 || loop === '1' || loop === 'track') return 'track'
  if (loop === 2 || loop === '2' || loop === 'queue') return 'queue'
  return 'none'
}

export const getNextTrack = (
  queue?: QueueLike<TrackLike> | null
): TrackLike | null => {
  if (!queue) return null
  try {
    if (queue.first) return queue.first
    if (typeof queue.at === 'function') return queue.at(0) ?? null
    if (typeof queue.toArray === 'function') return queue.toArray()[0] ?? null
    for (const item of queue as Iterable<TrackLike>) return item
  } catch {}
  return null
}

export const getQueueDuration = (queue?: QueueLike<TrackLike> | null) => {
  if (!queue) return 0
  try {
    const tracks =
      typeof queue.toArray === 'function'
        ? queue.toArray()
        : Array.from(queue as Iterable<TrackLike>)
    return tracks.reduce(
      (total, track) =>
        total + Number(track?.info?.length ?? track?.length ?? 0),
      0
    )
  } catch {
    return 0
  }
}

const createProgressBar = (position: number, length: number) => {
  const ratio = length > 0 ? Math.min(1, Math.max(0, position / length)) : 0
  const filled = Math.min(
    PROGRESS_SEGMENTS,
    Math.round(ratio * PROGRESS_SEGMENTS)
  )
  return '▰'.repeat(filled) + '▱'.repeat(PROGRESS_SEGMENTS - filled)
}

const _divider = () =>
  new Separator().setDivider(true).setSpacing(Spacing.Small)

const _controlButton = (
  customId: string,
  emoji: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  disabled = false
) =>
  new Button()
    .setCustomId(customId)
    .setEmoji(emoji)
    .setStyle(style)
    .setDisabled(disabled)

const createControlRows = (
  paused: boolean,
  loop: LoopMode,
  autoplay: boolean,
  radioState: RadioPreferenceState = null
) => {
  const transport = new ActionRow().addComponents(
    _controlButton('previous', PLAYBACK_E.previous),
    _controlButton(
      paused ? 'resume' : 'pause',
      paused ? PLAYBACK_E.resume : PLAYBACK_E.pause,
      paused ? ButtonStyle.Success : ButtonStyle.Primary
    ),
    _controlButton('skip', PLAYBACK_E.skip),
    _controlButton('shuffle', PLAYBACK_E.shuffle),
    _controlButton(
      'loop',
      loop === 'track' ? PLAYBACK_E.loop_one : PLAYBACK_E.loop,
      loop === 'none' ? ButtonStyle.Secondary : ButtonStyle.Success
    )
  )

  const utility = new ActionRow().addComponents(
    _controlButton('seek_back', '⏪'),
    _controlButton('seek_forward', '⏩'),
    _controlButton('volume_down', PLAYBACK_E.volume_down),
    _controlButton('volume_up', PLAYBACK_E.volume_up),
    _controlButton(
      'autoplay',
      '♾️',
      autoplay ? ButtonStyle.Success : ButtonStyle.Secondary
    )
  )

  const taste = new ActionRow().addComponents(
    _controlButton(
      'radio_like',
      '👍',
      radioState === 'liked' ? ButtonStyle.Success : ButtonStyle.Secondary
    ),
    _controlButton(
      'radio_dislike',
      '👎',
      radioState === 'disliked' ? ButtonStyle.Danger : ButtonStyle.Secondary
    )
  )

  return [transport, utility, taste]
}

type NowPlayingRenderOptions = {
  position?: number
  volume?: number
  loop?: string | number | null
  queueLength?: number
  queueDuration?: number
  title?: string
  uri?: string
  length?: number
  artist?: string
  requesterName?: string
  artworkUrl?: string
  paused?: boolean
  autoplay?: boolean
  radioState?: RadioPreferenceState
  showControls?: boolean
  nextTitle?: string
  nextUri?: string
  nextArtist?: string
}

const renderNowPlaying = ({
  position = 0,
  volume = 0,
  loop,
  queueLength = 0,
  queueDuration = 0,
  title = 'Unknown',
  uri = '',
  length = 0,
  artist,
  requesterName = 'Unknown',
  artworkUrl = '',
  paused = false,
  autoplay = false,
  radioState = null,
  showControls = false,
  nextTitle,
  nextUri,
  nextArtist
}: NowPlayingRenderOptions) => {
  const platform = getPlatform(uri)
  const loopMode = normalizeLoop(loop)

  const displayTitle = safeInline(title, MAX_TITLE_LENGTH) || 'Unknown track'
  const displayArtist =
    safeInline(artist, MAX_ARTIST_LENGTH) || 'Unknown artist'
  const displayRequester =
    safeInline(requesterName, MAX_REQUESTER_LENGTH) || 'Unknown'
  const linkUri = safeUrl(uri)
  const linkedTitle = linkUri ? `[${displayTitle}](${linkUri})` : displayTitle

  const durationKnown = length > 0
  const displayPosition = durationKnown
    ? Math.min(Math.max(0, position), length)
    : Math.max(0, position)
  const ratio = durationKnown
    ? Math.min(100, Math.max(0, Math.round((displayPosition / length) * 100)))
    : 0
  const remaining = durationKnown ? Math.max(0, length - displayPosition) : 0

  const progress = durationKnown
    ? [
        `\`${formatClock(displayPosition)}\` ${createProgressBar(
          displayPosition,
          length
        )} \`${formatClock(length)}\``,
        `-# ${ratio}% played  ·  ${formatClock(remaining)} left`
      ].join('\n')
    : '-# ◉ Live stream'

  const volumeIcon = volume === 0 ? '🔇' : volume < 50 ? '🔈' : '🔊'
  const equalizer = paused ? '▁▁▁▁▁▁▁' : '▂▄▆▇▆▄▂'
  const statusParts = [
    paused ? `⏸️ **PAUSED** ${equalizer}` : `▶️ **PLAYING** ${equalizer}`,
    `${volumeIcon} \`${volume}%\``
  ]
  if (loopMode === 'track') statusParts.push('🔂 **SONG LOOP**')
  else if (loopMode === 'queue') statusParts.push('🔁 **QUEUE LOOP**')
  if (autoplay) statusParts.push('♾️ **AUTOPLAY**')

  const displayNextTitle = safeInline(nextTitle, MAX_ARTIST_LENGTH)
  const displayNextArtist = safeInline(nextArtist, MAX_ARTIST_LENGTH)
  const nextLinkUri = safeUrl(nextUri)
  const linkedNext = displayNextTitle
    ? nextLinkUri
      ? `[${displayNextTitle}](${nextLinkUri})`
      : displayNextTitle
    : ''

  const queueMeta: string[] = []
  if (queueLength > 1) queueMeta.push(`+${queueLength - 1} in queue`)
  if (queueDuration > 0) queueMeta.push(`⏳ ${formatClock(queueDuration)} left`)

  const upNext = linkedNext
    ? [
        '-# ⏭️ **UP NEXT**',
        `**${linkedNext}**${
          displayNextArtist ? `  ·  ${displayNextArtist}` : ''
        }`,
        ...(queueMeta.length ? [`-# ${queueMeta.join('  ·  ')}`] : [])
      ].join('\n')
    : autoplay
      ? ['-# ⏭️ **UP NEXT**', '-# ♾️ Autoplay will choose the next track'].join(
          '\n'
        )
      : ['-# ⏭️ **UP NEXT**', '-# Queue is empty — add songs with `/play`'].join(
          '\n'
        )

  const trackContent = [`## ${linkedTitle}`, `-# 🎤 ${displayArtist}`].join(
    '\n'
  )

  const artwork = safeUrl(artworkUrl)
  const trackBlock = artwork
    ? new Section()
        .addComponents(
          new TextDisplay().setContent(trackContent),
          new TextDisplay().setContent(progress)
        )
        .setAccessory(
          new Thumbnail().setMedia(artwork).setDescription(displayTitle)
        )
    : new TextDisplay().setContent([trackContent, progress].join('\n'))

  const container = new Container()
    .setColor(platform.color)
    .addComponents(
      new TextDisplay().setContent(
        [
          '## 🐈 **MEOW MUSIC**',
          `-# ◉ NOW PLAYING  ·  ${platform.icon} ${platform.name}`
        ].join('\n')
      ),
      _divider(),
      trackBlock,
      _divider(),
      new TextDisplay().setContent(statusParts.join('   ·   ')),
      new TextDisplay().setContent(upNext),
      _divider()
    )

  if (showControls)
    container.addComponents(
      ...createControlRows(paused, loopMode, autoplay, radioState)
    )

  container.addComponents(
    new TextDisplay().setContent(`-# 👤 Requested by **${displayRequester}**`)
  )

  return container
}

export const createNowPlayingEmbed = (
  player: PlayerLike,
  track: TrackLike,
  client: AvatarClientLike
) => {
  const { position = 0, volume = 0, loop } = player || {}
  const { title = 'Unknown', uri = '', length = 0, requester } = track || {}
  const me = client?.me as
    | {
        avatarURL?: (options?: {
          extension?: string
        }) => string | null | undefined
      }
    | undefined
  const artworkUrl =
    track?.info?.artworkUrl ||
    (typeof me?.avatarURL === 'function'
      ? me.avatarURL({ extension: 'webp' })
      : undefined) ||
    ''
  const next = getNextTrack(player?.queue)

  let radioState: RadioPreferenceState = null
  try {
    const guildId = (player as { guildId?: string } | undefined)?.guildId
    if (guildId)
      radioState = trackRadioPreference(track, getRadioPrefs(guildId))
  } catch {}

  return renderNowPlaying({
    position,
    volume,
    loop,
    queueLength: getQueueLength(player?.queue),
    queueDuration: getQueueDuration(player?.queue),
    title,
    uri,
    length,
    artist: track?.info?.author ?? track?.author,
    requesterName:
      (requester as { username?: string } | undefined)?.username || 'Unknown',
    artworkUrl,
    paused: player?.paused === true,
    autoplay: player?.isAutoplayEnabled === true,
    radioState,
    showControls: true,
    nextTitle: next?.info?.title ?? next?.title,
    nextUri: next?.info?.uri ?? next?.uri,
    nextArtist: next?.info?.author ?? next?.author
  })
}

export const refreshNowPlaying = async (
  player: PlayerLike,
  client: AvatarClientLike
): Promise<boolean> => {
  const msg = player?.nowPlayingMessage as
    | EditableMessageLike
    | null
    | undefined
  if (!msg?.id || !msg.edit || !player?.current) return false

  try {
    await msg.edit({
      components: [createNowPlayingEmbed(player, player.current, client)],
      flags: FLAGS_UPDATE
    })
    return true
  } catch {
    return false
  }
}

type CardMoveClientLike = AvatarClientLike & {
  messages?: {
    write?: (
      channelId: string,
      body: { components: unknown[]; flags: number }
    ) => Promise<EditableMessageLike | null>
    delete?: (messageId: string, channelId: string) => Promise<unknown>
  }
}

export const moveNowPlayingCard = async (
  player: PlayerLike,
  client: CardMoveClientLike | null | undefined,
  channelId: string
): Promise<boolean> => {
  const current = player?.current
  const card = player?.nowPlayingMessage as
    | EditableMessageLike
    | null
    | undefined
  if (!current || !card?.id) return false

  const fromChannelId = String(card.channelId ?? player.textChannel ?? '')
  if (fromChannelId === channelId) return false
  if (typeof client?.messages?.write !== 'function') return false

  const sent = await client.messages
    .write(channelId, {
      components: [createNowPlayingEmbed(player, current, client)],
      flags: FLAGS_UPDATE
    })
    .catch(() => null)
  if (!sent?.id) return false

  player.textChannel = channelId
  player.nowPlayingMessage = sent
  rememberNowPlayingPointer(player.guildId, sent.id, channelId)

  try {
    if (typeof card.delete === 'function') await card.delete()
    else if (fromChannelId) {
      await client.messages.delete?.(String(card.id), fromChannelId)
    }
  } catch {}

  return true
}

export const updateNowPlayingEmbed = async (
  player: PlayerLike,
  client: AvatarClientLike
) => {
  const msg = player?.nowPlayingMessage as
    | EditableMessageLike
    | null
    | undefined
  if (!msg?.edit || !player?.current) {
    if (player) player.nowPlayingMessage = null
    return
  }

  try {
    await msg.edit({
      components: [createNowPlayingEmbed(player, player.current, client)],
      flags: FLAGS_UPDATE
    })
  } catch {
    player.nowPlayingMessage = null
  }
}

export type NowPlayingUIOptions = NowPlayingRenderOptions

export const createNowPlayingContainer = (options: NowPlayingUIOptions) =>
  renderNowPlaying({ ...options, showControls: false })
