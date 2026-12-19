export interface YandexMusicTrackNode {
  id: number | string
  title: string
  durationMs: number
  available: boolean
  isrc?: string
  artists: Array<{
    id: number
    name: string
  }>
  albums: Array<{
    id: number
    title: string
  }>
  ogImage?: string
  coverUri?: string
  [key: string]: unknown
}

export interface YandexMusicAlbumNode {
  id: number
  title: string
  available: boolean
  artists: Array<{
    id: number
    name: string
  }>
  volumes?: Array<YandexMusicTrackNode[]>
  [key: string]: unknown
}

export interface YandexMusicArtistNode {
  id: number
  name: string
  available: boolean
  [key: string]: unknown
}

export interface YandexMusicPlaylistNode {
  owner: {
    login: string
    name: string
  }
  kind: number
  title: string
  tracks?: Array<{ track: YandexMusicTrackNode }>
  [key: string]: unknown
}

export interface YandexMusicApiResponse<T> {
  result: T
}

export interface YandexMusicSearchResponse {
  tracks?: { results: YandexMusicTrackNode[] }
  albums?: { results: YandexMusicAlbumNode[] }
  artists?: { results: YandexMusicArtistNode[] }
  playlists?: { results: YandexMusicPlaylistNode[] }
}

export interface YandexMusicSimilarTracksResponse {
  similarTracks: YandexMusicTrackNode[]
}

export interface YandexMusicDownloadInfo {
  codec: string
  bitrateInKbps: number
  downloadInfoUrl: string
}
