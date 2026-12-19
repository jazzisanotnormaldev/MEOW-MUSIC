
import type {
  NormalizedPlaylistInfo,
  PlaylistData,
  PlaylistInfo,
  PlaylistPluginInfo,
  RawPlaylistData,
  RawPlaylistInfo,
  SourceResult,
  TrackData
} from '../typings/sources/source.types.ts'

export interface PlaylistNormalizationContext {
  sourceName?: string | null
  url?: string | null
}

const KNOWN_ALBUM_TYPES = new Set([
  'album',
  'single',
  'ep',
  'compilation',
  'audiobook'
])

function asNonEmptyString(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val)
  }
  return null
}

export function parseIsoDate(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null

  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    const ms = val < 1e11 ? val * 1000 : val
    const date = new Date(ms)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }

  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed) return null

    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed)
      const ms = trimmed.length === 10 ? num * 1000 : num
      const date = new Date(ms)
      return Number.isNaN(date.getTime()) ? null : date.toISOString()
    }

    const date = new Date(trimmed)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString()
  }

  return null
}

export function extractIdentifierFromUrl(
  url: string | null | undefined
): string | null {
  if (!url || typeof url !== 'string') return null

  const ytMatch = url.match(/[?&]list=([a-zA-Z0-9_-]+)/i)
  if (ytMatch?.[1]) return ytMatch[1]

  const spotifyMatch = url.match(
    /open\.spotify\.com\/(?:intl-[a-z]+\/)?(?:playlist|album|artist|show)\/([a-zA-Z0-9]+)/i
  )
  if (spotifyMatch?.[1]) return spotifyMatch[1]

  const appleMatch =
    url.match(/music\.apple\.com\/[^/]+\/(?:playlist|album)\/[^/]+\/([a-zA-Z0-9._-]+)/i) ??
    url.match(/music\.apple\.com\/[^/]+\/(?:playlist|album)\/([a-zA-Z0-9._-]+)/i)
  if (appleMatch?.[1]) return appleMatch[1]

  const deezerMatch = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(?:playlist|album)\/(\d+)/i)
  if (deezerMatch?.[1]) return deezerMatch[1]

  const tidalMatch = url.match(/tidal\.com\/(?:browse\/)?(?:playlist|album)\/([a-zA-Z0-9-]+)/i)
  if (tidalMatch?.[1]) return tidalMatch[1]

  const soundcloudMatch = url.match(/soundcloud\.com\/[^/]+\/sets\/([^/?#]+)/i)
  if (soundcloudMatch?.[1]) return soundcloudMatch[1]

  const bandcampMatch = url.match(/bandcamp\.com\/album\/([^/?#]+)/i)
  if (bandcampMatch?.[1]) return bandcampMatch[1]

  return null
}

export function inferSourceNameFromUrl(
  url: string | null | undefined
): string | null {
  if (!url || typeof url !== 'string') return null
  if (/(?:youtube\.com|youtu\.be)/i.test(url)) return 'youtube'
  if (/spotify\.com/i.test(url)) return 'spotify'
  if (/apple\.com/i.test(url)) return 'applemusic'
  if (/deezer\.com/i.test(url)) return 'deezer'
  if (/soundcloud\.com/i.test(url)) return 'soundcloud'
  if (/tidal\.com/i.test(url)) return 'tidal'
  if (/bandcamp\.com/i.test(url)) return 'bandcamp'
  if (/jiosaavn\.com/i.test(url)) return 'jiosaavn'
  if (/bilibili\.com/i.test(url)) return 'bilibili'
  if (/(?:163\.com|music\.163)/i.test(url)) return 'netease'
  if (/yandex\.(?:ru|com|music)/i.test(url)) return 'yandexmusic'
  if (/vk\.com/i.test(url)) return 'vkmusic'
  if (/qobuz\.com/i.test(url)) return 'qobuz'
  if (/audius\.co/i.test(url)) return 'audius'
  return null
}

export function buildPlaylistInfo(
  rawInfo: Partial<RawPlaylistInfo> = {},
  pluginInfo: PlaylistPluginInfo = {},
  tracks: TrackData[] = [],
  context?: PlaylistNormalizationContext
): NormalizedPlaylistInfo {
  const loadedTracks = Array.isArray(tracks) ? tracks.length : 0

  const name =
    asNonEmptyString(rawInfo.name) ??
    asNonEmptyString(pluginInfo.name) ??
    asNonEmptyString(pluginInfo.title) ??
    'Unknown Playlist'

  let selectedTrack =
    typeof rawInfo.selectedTrack === 'number' &&
    !Number.isNaN(rawInfo.selectedTrack)
      ? rawInfo.selectedTrack
      : 0

  if (loadedTracks > 0) {
    if (selectedTrack >= loadedTracks || selectedTrack < -1) {
      selectedTrack = 0
    }
  } else if (selectedTrack !== -1) {
    selectedTrack = -1
  }

  const identifier =
    asNonEmptyString(rawInfo.identifier) ??
    asNonEmptyString(pluginInfo.identifier) ??
    asNonEmptyString(pluginInfo.id) ??
    extractIdentifierFromUrl(context?.url) ??
    null

  const uri =
    asNonEmptyString(rawInfo.uri) ??
    asNonEmptyString(pluginInfo.uri) ??
    asNonEmptyString(pluginInfo.url) ??
    asNonEmptyString(pluginInfo.permalink_url) ??
    asNonEmptyString(context?.url) ??
    null

  let artworkUrl =
    asNonEmptyString(rawInfo.artworkUrl) ??
    asNonEmptyString(pluginInfo.artworkUrl) ??
    asNonEmptyString(pluginInfo.thumbnail) ??
    asNonEmptyString(pluginInfo.image) ??
    asNonEmptyString(pluginInfo.coverUrl) ??
    asNonEmptyString(pluginInfo.picture) ??
    null

  if (!artworkUrl && loadedTracks > 0) {
    for (const track of tracks) {
      const trackArt = asNonEmptyString(track?.info?.artworkUrl)
      if (trackArt) {
        artworkUrl = trackArt
        break
      }
    }
  }

  const author =
    asNonEmptyString(rawInfo.author) ??
    asNonEmptyString(pluginInfo.author) ??
    asNonEmptyString(pluginInfo.artist) ??
    asNonEmptyString(pluginInfo.owner) ??
    asNonEmptyString(pluginInfo.curator) ??
    asNonEmptyString(pluginInfo.uploader) ??
    asNonEmptyString(pluginInfo.creator) ??
    null

  const authorUrl =
    asNonEmptyString(rawInfo.authorUrl) ??
    asNonEmptyString(pluginInfo.authorUrl) ??
    asNonEmptyString(pluginInfo.author_url) ??
    asNonEmptyString(pluginInfo.ownerUrl) ??
    asNonEmptyString(pluginInfo.owner_url) ??
    asNonEmptyString(pluginInfo.artistUrl) ??
    asNonEmptyString(pluginInfo.artist_url) ??
    null

  const sourceName =
    asNonEmptyString(rawInfo.sourceName) ??
    asNonEmptyString(pluginInfo.sourceName) ??
    asNonEmptyString(context?.sourceName) ??
    inferSourceNameFromUrl(uri) ??
    asNonEmptyString(tracks[0]?.info?.sourceName) ??
    null

  let totalTracksRaw: number | null = null
  let hasExplicitNullTotal = false

  const candidateTotals = [
    rawInfo.totalTracks,
    pluginInfo.totalTracks,
    pluginInfo.total,
    pluginInfo.trackCount,
    pluginInfo.nb_tracks
  ]

  for (const candidate of candidateTotals) {
    if (
      typeof candidate === 'number' &&
      Number.isFinite(candidate) &&
      candidate >= 0
    ) {
      if (totalTracksRaw === null) {
        totalTracksRaw = Math.floor(candidate)
      }
    } else if (candidate === null) {
      hasExplicitNullTotal = true
    }
  }

  const isExplicitlyUnknownTotal =
    totalTracksRaw === null && hasExplicitNullTotal

  const explicitPartial =
    rawInfo.isPartial === true || pluginInfo.isPartial === true

  const isConfirmedPartial =
    explicitPartial ||
    (totalTracksRaw !== null && totalTracksRaw > loadedTracks)

  const isConfirmedComplete =
    !isConfirmedPartial &&
    !isExplicitlyUnknownTotal &&
    (
      (totalTracksRaw !== null && totalTracksRaw <= loadedTracks) ||
      rawInfo.isPartial === false ||
      pluginInfo.isPartial === false ||
      (loadedTracks === 0 && !hasExplicitNullTotal)
    )

  const isPartial = isConfirmedPartial

  let totalTracks: number | null
  if (totalTracksRaw !== null) {
    totalTracks = totalTracksRaw
  } else if (isConfirmedComplete) {
    totalTracks = loadedTracks
  } else {
    totalTracks = null
  }

  let loadedDuration = 0
  let hasStreamOrUnknown = false

  for (const track of tracks) {
    const isStream = track?.info?.isStream === true
    const length =
      typeof track?.info?.length === 'number' ? track.info.length : 0

    if (isStream || length <= 0) {
      hasStreamOrUnknown = true
    } else {
      loadedDuration += Math.round(length)
    }
  }

  let explicitTotalDuration: number | null = null
  const candidateDurations = [
    rawInfo.totalDuration,
    pluginInfo.totalDuration,
    pluginInfo.duration
  ]

  for (const candidate of candidateDurations) {
    if (
      typeof candidate === 'number' &&
      Number.isFinite(candidate) &&
      candidate >= 0
    ) {
      explicitTotalDuration = Math.round(candidate)
      break
    }
  }

  let totalDuration: number | null = null
  if (explicitTotalDuration !== null) {
    totalDuration = explicitTotalDuration
  } else if (!isConfirmedComplete) {
    totalDuration = null
  } else if (loadedTracks === 0) {
    totalDuration = 0
  } else if (hasStreamOrUnknown) {
    totalDuration = null
  } else {
    totalDuration = loadedDuration
  }

  const collectionType =
    typeof pluginInfo.type === 'string' ? pluginInfo.type.toLowerCase().trim() : ''

  let isAlbum = false
  if (typeof rawInfo.isAlbum === 'boolean') {
    isAlbum = rawInfo.isAlbum
  } else if (typeof pluginInfo.isAlbum === 'boolean') {
    isAlbum = pluginInfo.isAlbum
  } else {
    isAlbum =
      KNOWN_ALBUM_TYPES.has(collectionType) ||
      (typeof identifier === 'string' && identifier.startsWith('OLAK')) ||
      (typeof uri === 'string' &&
        (/[?&]list=OLAK/i.test(uri) || /\/album\//i.test(uri)))
  }

  let isExplicit: boolean | null = null
  const authoritativeExplicit =
    typeof rawInfo.isExplicit === 'boolean'
      ? rawInfo.isExplicit
      : typeof pluginInfo.isExplicit === 'boolean'
        ? pluginInfo.isExplicit
        : null

  let anyExplicit = false
  let determinableCount = 0

  for (const track of tracks) {
    const trackRecord = track as unknown as Record<string, unknown>
    const infoRecord = trackRecord.info as Record<string, unknown> | undefined
    const pluginRecord = trackRecord.pluginInfo as Record<string, unknown> | undefined

    const trackExplicit =
      typeof infoRecord?.isExplicit === 'boolean'
        ? (infoRecord.isExplicit as boolean)
        : typeof pluginRecord?.isExplicit === 'boolean'
          ? (pluginRecord.isExplicit as boolean)
          : typeof pluginRecord?.explicit === 'boolean'
            ? (pluginRecord.explicit as boolean)
            : null

    if (trackExplicit !== null) {
      determinableCount++
      if (trackExplicit === true) {
        anyExplicit = true
        break
      }
    }
  }

  if (anyExplicit) {
    isExplicit = true
  } else if (authoritativeExplicit !== null) {
    isExplicit = authoritativeExplicit
  } else if (
    isConfirmedComplete &&
    loadedTracks > 0 &&
    determinableCount === loadedTracks
  ) {
    isExplicit = false
  } else {
    isExplicit = null
  }

  const createdAt =
    parseIsoDate(rawInfo.createdAt) ??
    parseIsoDate(pluginInfo.createdAt) ??
    parseIsoDate(pluginInfo.created_at) ??
    parseIsoDate(pluginInfo.releaseDate) ??
    parseIsoDate(pluginInfo.release_date) ??
    null

  const updatedAt =
    parseIsoDate(rawInfo.updatedAt) ??
    parseIsoDate(pluginInfo.updatedAt) ??
    parseIsoDate(pluginInfo.updated_at) ??
    parseIsoDate(pluginInfo.modifiedAt) ??
    parseIsoDate(pluginInfo.lastModified) ??
    parseIsoDate(pluginInfo.last_modified) ??
    null

  const normalized: NormalizedPlaylistInfo = {
    name,
    selectedTrack,
    identifier,
    uri,
    artworkUrl,
    author,
    authorUrl,
    sourceName,
    totalTracks,
    loadedTracks,
    totalDuration,
    loadedDuration,
    isAlbum
  }

  if (isPartial === true) {
    normalized.isPartial = true
  }

  if (typeof isExplicit === 'boolean') {
    normalized.isExplicit = isExplicit
  }

  if (createdAt !== null) {
    normalized.createdAt = createdAt
  }

  if (updatedAt !== null) {
    normalized.updatedAt = updatedAt
  }

  return normalized
}

export function normalizePlaylistData(
  data: RawPlaylistData | PlaylistData,
  context?: PlaylistNormalizationContext
): PlaylistData {
  const tracks = Array.isArray(data.tracks) ? data.tracks : []
  const pluginInfo = (data.pluginInfo ?? {}) as PlaylistPluginInfo
  const rawInfo = (data.info ?? {}) as Partial<RawPlaylistInfo>

  delete (rawInfo as Record<string, unknown>).description

  const normalizedInfo = buildPlaylistInfo(
    rawInfo,
    pluginInfo,
    tracks,
    context
  )

  data.info = normalizedInfo
  data.pluginInfo = pluginInfo
  data.tracks = tracks

  for (const track of tracks) {
    track.userData ??= {}
  }

  return data as PlaylistData
}

export function normalizePlaylistResult<T extends SourceResult | unknown>(
  result: T,
  context?: PlaylistNormalizationContext
): T {
  if (!result || typeof result !== 'object' || !('loadType' in result)) {
    return result
  }

  const res = result as { loadType: string; data?: unknown }

  if (
    res.loadType === 'playlist' ||
    res.loadType === 'album' ||
    res.loadType === 'artist' ||
    (res.loadType !== 'empty' &&
      res.loadType !== 'error' &&
      res.data &&
      typeof res.data === 'object' &&
      'tracks' in res.data &&
      'info' in res.data)
  ) {
    res.loadType = 'playlist'
    const playlistData = res.data as RawPlaylistData
    res.data = normalizePlaylistData(playlistData, context)
  }

  return result
}
