export interface AudiusArtwork {
  '150x150'?: string
  '480x480'?: string
  '1000x1000'?: string
}

export interface AudiusUser {
  id: string
  name: string
  handle: string
  profile_picture?: AudiusArtwork
}

export interface AudiusTrack {
  id: string
  title: string
  duration: number
  permalink: string
  user: AudiusUser
  artwork?: AudiusArtwork | string
}

export interface AudiusPlaylist {
  id: string
  playlist_name: string
  is_album: boolean
  permalink: string
  user: AudiusUser
  artwork?: AudiusArtwork | string
}

export interface AudiusApiResponse<T> {
  data: T
}
