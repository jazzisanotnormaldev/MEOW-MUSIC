export interface MonochromeSourceConfig {
  enabled: boolean
  instances?: string[]
  streamingInstances?: string[]
  qobuzInstances?: string[]
  quality?: 'HI_RES_LOSSLESS' | 'LOSSLESS' | 'HIGH' | 'LOW'
  qobuzQuality?: number
}

export interface InstanceHealth {
  url: string
  score: number
  lastFailure: number
  failures: number
  activeRequests: number
  version?: string
}

export interface MonochromeNormalization {
  replayGain: number
  peakAmplitude: number
}

export interface MonochromeArtist {
  id: number
  name: string
  url?: string
  picture?: string
  handle?: string | null
  type?: string
}

export interface MonochromeAlbum {
  id: number
  title: string
  url?: string
  cover: string
  vibrantColor?: string
  releaseDate?: string
  numberOfTracks?: number
  artist?: MonochromeArtist
  artists?: MonochromeArtist[]
  mediaMetadata?: {
    tags: string[]
  }
}

export interface MonochromeTrack {
  id: number
  title: string
  version?: string
  duration: number
  trackNumber: number
  volumeNumber: number
  isrc: string
  url: string
  audioQuality: string
  audioModes?: string[]
  explicit: boolean
  streamReady?: boolean
  allowStreaming?: boolean
  artist: MonochromeArtist
  artists: MonochromeArtist[]
  album: MonochromeAlbum
  mediaMetadata?: {
    tags: string[]
  }
}

export interface MonochromeVideo {
  id: number
  title: string
  duration: number
  image: string
  artist: MonochromeArtist
  artists: MonochromeArtist[]
  type?: string
  quality?: string
}

export interface MonochromePlaylistMetadata {
  uuid: string
  title: string
  numberOfTracks: number
  description: string
  image: string
  url: string
}

export interface MonochromeResponse<T> {
  version: string
  data: T
}

export interface MonochromePagedItems<T> {
  items: T[]
  limit: number
  offset: number
  totalNumberOfItems: number
}

export interface MonochromeSearchResults {
  tracks?: MonochromePagedItems<MonochromeTrack>
  albums?: MonochromePagedItems<MonochromeAlbum>
  artists?: MonochromePagedItems<MonochromeArtist>
  playlists?: MonochromePagedItems<MonochromePlaylistMetadata>
  videos?: MonochromePagedItems<MonochromeVideo>
}

export interface MonochromeManifestAttributes {
  uri: string
  formats: string[]
  manifest?: string
  previewReason?: string
  trackPresentation?: string
  trackAudioNormalizationData?: MonochromeNormalization
  albumAudioNormalizationData?: MonochromeNormalization
}

export interface MonochromeManifestResponse {
  version: string
  data: {
    data: {
      id: string
      type: string
      attributes: MonochromeManifestAttributes
    }
  }
}

export interface TidalLyrics {
  trackId: number
  lyricsProvider: string
  providerLyricsId: string
  lyrics: string
  subtitles: string
}

export interface MonochromeLyricsResponse {
  version: string
  lyrics: TidalLyrics
}

export interface MonochromeV2Track {
  id?: string
  trackId: string
  title: string
  duration: number
  isrc?: string
  explicit?: boolean
  playable?: boolean
  artistIds?: string[]
  artistNames?: string[]
  artists?: Array<{
    artistId: string
    name: string
    username?: string
    displayName?: string
    avatar?: string
  }>
  releaseId?: string
  recordingId?: string
  artwork?: string
  discNumber?: number
  trackNumber?: number
}

export interface MonochromeV2Release {
  id?: string
  releaseId: string
  title: string
  releaseType?: string
  releaseDate?: string
  label?: string
  artwork?: string
  trackCount?: number
  artists?: Array<{
    artistId: string
    name: string
    username?: string
    displayName?: string
    avatar?: string
  }>
  artistIds?: string[]
  artistNames?: string[]
  tracks?: MonochromeV2Track[]
}

export interface MonochromeV2Artist {
  id?: string
  artistId: string
  name: string
  username?: string
  displayName?: string
  sortName?: string
  avatar?: string
  bio?: string
  topTracks?: MonochromeV2Track[]
  releases?: MonochromeV2Release[]
  albums?: MonochromeV2Release[]
  singles?: MonochromeV2Release[]
  compilations?: MonochromeV2Release[]
}

export interface MonochromeV2SearchResponse {
  tracks?: MonochromeV2Track[]
  releases?: MonochromeV2Release[]
  artists?: MonochromeV2Artist[]
  topResults?: unknown[]
}
