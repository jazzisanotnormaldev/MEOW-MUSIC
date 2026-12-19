const BASE_STYLE = 1

type MusicPlatform = Readonly<{
  name: string
  source: string
  color: number
  emoji: string
  icon: string
  style: number
}>

const createPlatform = (
  name: string,
  source: string,
  emoji: string,
  icon: string,
  color: number
): MusicPlatform =>
  Object.freeze({
    name,
    source,
    color,
    emoji,
    icon,
    style: BASE_STYLE
  })

export const MUSIC_PLATFORMS = Object.freeze({
  youtube: createPlatform(
    'YouTube',
    'ytsearch',
    '<:youtube:1326295615017058304>',
    '📺',
    0xed4245
  ),
  soundcloud: createPlatform(
    'SoundCloud',
    'scsearch',
    '<:soundcloud:1326295646818406486>',
    '🎵',
    0xff5500
  ),
  spotify: createPlatform(
    'Spotify',
    'spsearch',
    '<:spotify:1326702792269893752>',
    '🎧',
    0x1db954
  ),
  deezer: createPlatform(
    'Deezer',
    'dzsearch',
    '<:Deezer_New_Icon:1398710505106964632>',
    '🎶',
    0xa238ff
  )
})

export const PLAYBACK_E = Object.freeze({
  volume_up: '🔊',
  volume_down: '🔉',
  mute: '🔇',
  unmute: '🔈',
  loop: '🔁',
  loop_one: '🔂',
  shuffle: '🔀',
  previous: '⏮️',
  resume: '▶️',
  pause: '⏸️',
  skip: '⏭️'
})
