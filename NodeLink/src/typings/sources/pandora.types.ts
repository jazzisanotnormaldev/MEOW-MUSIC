
import type { TrackData, TrackInfo } from './source.types.ts'

export interface PandoraCsrfToken {
  raw: string
  parsed: string
}

export interface PandoraSourceConfig {
  csrfToken?: string
  remoteTokenUrl?: string
  enabled?: boolean
}

export interface PandoraRemoteTokenResponse {
  success: boolean
  authToken?: string
  csrfToken?: string
  expires_in_seconds?: number
}

export interface PandoraAuthResponse {
  authToken?: string
  errorCode?: number
}

export interface PandoraApiError {
  message?: string
  errorCode?: number
  errors?: unknown[]
}

export interface PandoraArtwork {
  artId?: string
  dominantColor?: string
  artUrl?: string
  url?: string
}

export interface PandoraArtistRef {
  name?: string
  __typename?: string
}

export interface PandoraTrackAnnotation {
  type?: string
  name?: string
  pandoraId?: string
  id?: string
  artistName?: string | PandoraArtistRef
  programName?: string
  shareableUrlPath?: string
  urlPath?: string
  icon?: PandoraArtwork
  art?: PandoraArtwork[]
  duration?: number
  trackLength?: number
  length?: number
  isrc?: string
}

export interface PandoraSearchResult {
  results?: unknown[]
  annotations?: Record<string, PandoraTrackAnnotation>
}

export interface PandoraPlaylistRequest {
  request: {
    pandoraId: string
    playlistVersion: number
    offset: number
    limit: number
    annotationLimit: number
    allowedTypes: string[]
    bypassPrivacyRules: boolean
  }
}

export interface PandoraPlaylistResponse {
  name?: string
  annotations?: Record<string, PandoraTrackAnnotation>
}

export interface PandoraStationDetails {
  name?: string
  seeds?: PandoraStationSeed[]
  message?: string
}

export interface PandoraStationSeed {
  song?: {
    songTitle?: string
    artistSummary?: string
    songDetailUrl?: string
    songId?: string
  }
  art?: Array<{ url?: string }>
}

export interface PandoraPlaylistItem {
  songName?: string
  artistName?: string
  songDetailUrl?: string
  albumArtUrl?: string
  songId?: string
  trackLength?: number
}

export interface PandoraStationPlaylistResponse {
  items?: PandoraPlaylistItem[]
}

export interface PandoraPodcastDetails {
  details?: {
    podcastProgramDetails?: { type?: string }
    podcastEpisodeDetails?: { type?: string; pandoraId?: string }
    annotations?: Record<string, PandoraTrackAnnotation>
  }
  message?: string
}

export interface PandoraPodcastEpisodesResponse {
  episodes?: {
    episodesWithLabel?: Array<{
      episodes?: string[]
    }>
  }
  message?: string
}

export interface PandoraAnnotateResponse {
  annotations?: Record<string, PandoraTrackAnnotation>
  message?: string
}

export interface PandoraArtistGraphQLResponse {
  data?: {
    entity?: {
      name?: string
      topTracksWithCollaborations?: PandoraTrackAnnotation[]
    }
  }
  errors?: unknown[]
}

export interface PandoraCatalogDetailsResponse {
  annotations?: Record<string, PandoraTrackAnnotation>
  errors?: unknown[]
}

export type PandoraTrackData = TrackData

export interface PandoraTrackInfo extends TrackInfo {
  sourceName: 'pandora'
}
