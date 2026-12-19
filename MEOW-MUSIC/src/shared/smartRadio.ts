
import { getDatabase } from '../utils/collections.ts'
import { songKeyOf } from './playback.ts'
import { normalizeMatchText } from './spotifyMatch.ts'

export type RadioSeedTrack = {
  title: string
  author: string
  uri: string
}

export type RadioPrefs = {
  likedArtists: string[]
  likedSongs: string[]
  dislikedArtists: string[]
  dislikedSongs: string[]
  seedTracks: RadioSeedTrack[]
}

type RadioPrefsDoc = RadioPrefs & {
  _id: string
  guildId: string
  updatedAt: string
}

export const RADIO_PREFS_CAPS = {
  artists: 1_000,
  songs: 5_000
} as const

const emptyPrefs = (): RadioPrefs => ({
  likedArtists: [],
  likedSongs: [],
  dislikedArtists: [],
  dislikedSongs: [],
  seedTracks: []
})

const prefsCol = () => getDatabase().collection<RadioPrefsDoc>('radioPrefs')

const asStringList = (value: unknown, cap: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(-cap)
    : []

function normalizeSeedTracks(tracks: Iterable<unknown>): RadioSeedTrack[] {
  const out: RadioSeedTrack[] = []
  const seen = new Set<string>()
  for (const entry of tracks) {
    const value = entry as Partial<RadioSeedTrack> | null | undefined
    const title = typeof value?.title === 'string' ? value.title.trim() : ''
    const author = typeof value?.author === 'string' ? value.author.trim() : ''
    const uri = typeof value?.uri === 'string' ? value.uri.trim() : ''
    if (!title && !uri) continue
    const key = (uri || title).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ title, author, uri })
    if (out.length >= RADIO_SEED_CAP) break
  }
  return out
}

const normalizePrefs = (doc: unknown): RadioPrefs => {
  const value = doc as Partial<Record<keyof RadioPrefs, unknown>> | null
  if (!value || typeof value !== 'object') return emptyPrefs()
  return {
    likedArtists: asStringList(value.likedArtists, RADIO_PREFS_CAPS.artists),
    likedSongs: asStringList(value.likedSongs, RADIO_PREFS_CAPS.songs),
    dislikedArtists: asStringList(
      value.dislikedArtists,
      RADIO_PREFS_CAPS.artists
    ),
    dislikedSongs: asStringList(value.dislikedSongs, RADIO_PREFS_CAPS.songs),
    seedTracks: Array.isArray(value.seedTracks)
      ? normalizeSeedTracks(value.seedTracks)
      : []
  }
}

export const getRadioPrefs = (guildId: string): RadioPrefs => {
  if (!guildId) return emptyPrefs()
  try {
    return normalizePrefs(prefsCol().findById(guildId))
  } catch {
    return emptyPrefs()
  }
}

const persistPrefs = (guildId: string, prefs: RadioPrefs): RadioPrefs => {
  const doc: RadioPrefsDoc = {
    _id: guildId,
    guildId,
    ...prefs,
    updatedAt: new Date().toISOString()
  }
  try {
    const col = prefsCol()
    const updated = col.update({ _id: guildId }, doc)
    if (!updated) col.insert(doc)
  } catch {}
  return prefs
}

export const radioArtistKey = (author: unknown): string => {
  const primary =
    String(author ?? '')
      .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i)
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  return normalizeMatchText(primary)
    .split(' ')
    .map((token) =>
      token.length > 5 && token.endsWith('vevo') ? token.slice(0, -4) : token
    )
    .filter((token) => token && token !== 'topic' && token !== 'vevo')
    .join(' ')
    .trim()
}

const trackAuthor = (track: unknown): string => {
  const value = track as
    | { info?: { author?: unknown }; author?: unknown }
    | null
    | undefined
  const author = value?.info?.author ?? value?.author
  return typeof author === 'string' ? author : ''
}

export const radioTrackArtistKey = (track: unknown): string =>
  radioArtistKey(trackAuthor(track))

export const radioSameSongKey = (left: string, right: string): boolean => {
  if (!left || !right) return false
  if (left === right) return true
  const a = new Set(left.split(' ').filter(Boolean))
  const b = new Set(right.split(' ').filter(Boolean))
  if (!a.size || !b.size) return false
  let overlap = 0
  for (const token of a) if (b.has(token)) overlap++
  const union = a.size + b.size - overlap
  return union > 0 && overlap / union >= 0.75
}

const addCapped = (list: string[], entry: string, cap: number): string[] => {
  if (!entry || list.includes(entry)) return list
  return [...list, entry].slice(-cap)
}

const record = (
  guildId: string,
  track: unknown,
  kind: 'like' | 'dislike'
): RadioPrefs => {
  const prefs = getRadioPrefs(guildId)
  const songKey = songKeyOf(track)
  const artistKey = radioTrackArtistKey(track)
  if (!songKey && !artistKey) return prefs

  const target =
    kind === 'like'
      ? { songs: 'likedSongs' as const, artists: 'likedArtists' as const }
      : {
          songs: 'dislikedSongs' as const,
          artists: 'dislikedArtists' as const
        }
  const opposite =
    kind === 'like'
      ? { songs: 'dislikedSongs' as const, artists: 'dislikedArtists' as const }
      : { songs: 'likedSongs' as const, artists: 'likedArtists' as const }

  const next: RadioPrefs = { ...prefs }
  if (songKey) {
    next[target.songs] = addCapped(
      prefs[target.songs].filter((key) => !radioSameSongKey(key, songKey)),
      songKey,
      RADIO_PREFS_CAPS.songs
    )
    next[opposite.songs] = prefs[opposite.songs].filter(
      (key) => !radioSameSongKey(key, songKey)
    )
  }
  if (artistKey) {
    next[target.artists] = addCapped(
      prefs[target.artists],
      artistKey,
      RADIO_PREFS_CAPS.artists
    )
    next[opposite.artists] = prefs[opposite.artists].filter(
      (key) => key !== artistKey
    )
  }
  return persistPrefs(guildId, next)
}

export const recordRadioLike = (guildId: string, track: unknown): RadioPrefs =>
  record(guildId, track, 'like')

export const recordRadioDislike = (
  guildId: string,
  track: unknown
): RadioPrefs => record(guildId, track, 'dislike')

export const recordLikedArtists = (
  guildId: string,
  authors: Iterable<unknown>
): RadioPrefs => {
  const prefs = getRadioPrefs(guildId)
  let likedArtists = prefs.likedArtists
  let dislikedArtists = prefs.dislikedArtists
  for (const author of authors) {
    const key = radioArtistKey(author)
    if (!key) continue
    likedArtists = addCapped(likedArtists, key, RADIO_PREFS_CAPS.artists)
    dislikedArtists = dislikedArtists.filter((entry) => entry !== key)
  }
  return persistPrefs(guildId, { ...prefs, likedArtists, dislikedArtists })
}

type PrefMatcherSide = {
  artists: Set<string>
  songTokenSets: Set<string>[]
}

const tokenSetOf = (key: string): Set<string> =>
  new Set(key.split(' ').filter(Boolean))

const tokenSetsMatch = (a: Set<string>, b: Set<string>): boolean => {
  if (!a.size || !b.size) return false
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a]
  if (smaller.size / larger.size < 0.75) return false
  let overlap = 0
  for (const token of smaller) if (larger.has(token)) overlap++
  const union = a.size + b.size - overlap
  return union > 0 && overlap / union >= 0.75
}

const buildSide = (songs: string[], artists: string[]): PrefMatcherSide => ({
  artists: new Set(artists),
  songTokenSets: songs.map(tokenSetOf)
})

const matchesSide = (track: unknown, side: PrefMatcherSide): boolean => {
  const artistKey = radioTrackArtistKey(track)
  if (artistKey && side.artists.has(artistKey)) return true
  const songKey = songKeyOf(track)
  if (!songKey) return false
  const tokens = tokenSetOf(songKey)
  return side.songTokenSets.some((set) => tokenSetsMatch(set, tokens))
}

export type RadioPreferenceState = 'liked' | 'disliked' | null

export const trackRadioPreference = (
  track: unknown,
  prefs: RadioPrefs
): RadioPreferenceState => {
  if (
    matchesSide(track, buildSide(prefs.dislikedSongs, prefs.dislikedArtists))
  ) {
    return 'disliked'
  }
  if (matchesSide(track, buildSide(prefs.likedSongs, prefs.likedArtists))) {
    return 'liked'
  }
  return null
}

const RADIO_SEED_CAP = 50

type RadioSeedState = {
  sessions: Map<string, RadioSeedTrack[]>
  bags: Map<string, number[]>
}
const RADIO_SEED_STATE_KEY = Symbol.for('meow.music.smartRadio.seedState')
const seedStateHolder = globalThis as unknown as Record<
  symbol,
  RadioSeedState | undefined
>
let seedState = seedStateHolder[RADIO_SEED_STATE_KEY]
if (!seedState) {
  seedState = {
    sessions: new Map<string, RadioSeedTrack[]>(),
    bags: new Map<string, number[]>()
  }
  seedStateHolder[RADIO_SEED_STATE_KEY] = seedState
}
const seedSessions = seedState.sessions
const seedBags = seedState.bags

export const setRadioSeedSession = (
  guildId: string,
  tracks: Iterable<unknown>
): void => {
  if (!guildId) return
  const seeds = normalizeSeedTracks(tracks)
  if (!seeds.length) {
    clearRadioSeedSession(guildId)
    return
  }
  seedSessions.set(guildId, seeds)
  seedBags.delete(guildId)
  persistPrefs(guildId, { ...getRadioPrefs(guildId), seedTracks: seeds })
}

export const getRadioSeedSession = (
  guildId: string
): RadioSeedTrack[] | null => {
  const memory = seedSessions.get(guildId)
  if (memory?.length) return memory
  const persisted = getRadioPrefs(guildId).seedTracks
  if (persisted.length) {
    seedSessions.set(guildId, persisted)
    return persisted
  }
  return null
}

export const clearRadioSeedSession = (guildId: string): void => {
  seedSessions.delete(guildId)
  seedBags.delete(guildId)
  try {
    const prefs = getRadioPrefs(guildId)
    if (prefs.seedTracks.length) {
      persistPrefs(guildId, { ...prefs, seedTracks: [] })
    }
  } catch {}
}

export const pickNextRadioSeed = (guildId: string): RadioSeedTrack | null => {
  const seeds = getRadioSeedSession(guildId)
  if (!seeds?.length) return null
  let bag = seedBags.get(guildId)
  if (!bag?.length) {
    bag = seeds.map((_, index) => index)
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[bag[i], bag[j]] = [bag[j] as number, bag[i] as number]
    }
  }
  const next = bag.pop() as number
  seedBags.set(guildId, bag)
  return seeds[next] ?? null
}

export const applyRadioPrefs = <T>(
  pool: T[],
  prefs: RadioPrefs,
  options?: { avoidArtistKey?: string }
): T[] => {
  const avoidKey = options?.avoidArtistKey ?? ''
  const hasPrefs =
    prefs.likedArtists.length ||
    prefs.likedSongs.length ||
    prefs.dislikedArtists.length ||
    prefs.dislikedSongs.length
  if (!hasPrefs && !avoidKey) {
    return pool
  }

  const dislikedSide = buildSide(prefs.dislikedSongs, prefs.dislikedArtists)
  const likedSide = buildSide(prefs.likedSongs, prefs.likedArtists)
  const filtered = pool.filter((track) => !matchesSide(track, dislikedSide))
  const liked = filtered.filter((track) => matchesSide(track, likedSide))

  const likedSet = new Set<T>(liked)
  const ordered = liked.length
    ? [...liked, ...filtered.filter((track) => !likedSet.has(track))]
    : filtered

  if (!avoidKey) return ordered
  const fresh = ordered.filter(
    (track) => radioTrackArtistKey(track) !== avoidKey
  )
  if (!fresh.length) return ordered
  return [
    ...fresh,
    ...ordered.filter((track) => radioTrackArtistKey(track) === avoidKey)
  ]
}
