
export interface BandcampApiSearchResult {
  type?: string
  id?: number
  art_id?: number | null
  name?: string
  band_name?: string
  album_name?: string | null
  item_url_path?: string
  img?: string | null
}

export interface BandcampApiSearchResponse {
  auto?: {
    results?: BandcampApiSearchResult[]
  }
}

export interface BandcampTralbumTrack {
  track_id?: string | number
  id?: string | number
  title_link?: string
  title?: string
  duration?: number
  file?: Record<string, string>
}

export interface BandcampTralbumData {
  artist?: string
  art_id?: string | number
  current?: {
    title?: string
    isrc?: string | null
  }
  trackinfo?: BandcampTralbumTrack[]
}

export interface BandcampJsonLdData {
  name?: string
  duration?: string
  isrcCode?: string | null
  image?: string | null
  byArtist?: {
    name?: string
  }
  additionalProperty?: Array<{
    name?: string
    value?: string | number
  }>
}

export interface BandcampTrackBuildInput {
  identifier?: string | null
  isSeekable?: boolean
  author?: string | null
  length?: number
  isStream?: boolean
  title?: string | null
  uri: string
  artworkUrl: string | null
  isrc?: string | null
}
