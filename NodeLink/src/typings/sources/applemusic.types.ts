import type { SourceResult, TrackInfo } from './source.types.ts'

export interface AppleMusicArtwork {
  url: string

  width: number

  height: number
}

export interface AppleMusicEditorialVideo {
  motionDetailSquare?: { video: string }
  motionDetailTall?: { video: string }
  motionSquareVideo1x1?: { video: string }
  motionArtistFullscreen16x9?: { video: string }
  motionArtistSquare1x1?: { video: string }
  motionArtistSquare?: { video: string }
  motionArtistFullscreen?: { video: string }
}

export interface AppleMusicAttributes {
  name?: string

  artistName?: string

  url?: string

  artwork?: AppleMusicArtwork

  durationInMillis?: number

  contentRating?: string

  isrc?: string

  albumName?: string

  previews?: Array<{ url: string }>

  editorialVideo?: AppleMusicEditorialVideo

  trackCount?: number

  curatorName?: string
}

export interface AppleMusicResource {
  id: string

  type: string

  attributes?: AppleMusicAttributes

  relationships?: {
    tracks?: {
      data?: AppleMusicResource[]
      meta?: { total?: number }
    }
    albums?: {
      data?: AppleMusicResource[]
    }
  }

  artistUrl?: string
}

export interface AppleMusicApiResponse {
  data?: AppleMusicResource[]

  results?: {
    songs?: { data?: AppleMusicResource[] }
    albums?: { data?: AppleMusicResource[] }
    playlists?: { data?: AppleMusicResource[] }
    artists?: { data?: AppleMusicResource[] }
  }
}

export interface AppleMusicTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: {
    albumName?: string
    albumUrl?: string
    artistUrl?: string
    previewUrl?: string
    hlsVideoUrl?: string
    type?: string
    trackCount?: number | null
  }
}

export type AppleMusicSourceResult =
  | { loadType: 'track'; data: AppleMusicTrackData }
  | { loadType: 'search'; data: AppleMusicTrackData[] }
  | {
      loadType: 'playlist'
      data: {
        info: { name: string; selectedTrack: number }
        tracks: AppleMusicTrackData[]
      }
    }
  | { loadType: 'empty'; data: Record<string, never> }
  | { exception: { message: string; severity: string } }
  | SourceResult
