export type SpotifyTokenType = 'official' | 'anonymous' | 'mobile'

export interface SpotifyGraphQLOperation {
  name: string
  hash: string
}

export interface SpotifyMetadataResponse {
  name?: string
  canonical_uri?: string
  gid?: string
  explicit?: boolean
  duration?: number
  artist?: Array<{ name: string }>
  album?: {
    name?: string
    cover_group?: {
      image?: Array<{ file_id: string; size: string }>
    }
  }
  external_id?: Array<{ type: string; id: string }>
}

export interface SpotifyPagingObject<T> {
  items: T[]
  total: number
  limit: number
  next: string | null
  offset: number
  previous: string | null
}

export interface SpotifyArtist {
  id: string
  name: string
  external_urls: { spotify: string }
  images?: Array<{ url: string }>
}

export interface SpotifyTrack {
  id: string
  name: string
  artists: SpotifyArtist[]
  duration_ms: number
  explicit: boolean
  external_urls: { spotify: string }
  external_ids?: { isrc?: string }
  album?: {
    images: Array<{ url: string }>
    name: string
  }
  uri?: string
}

export interface SpotifyAlbum {
  id: string
  name: string
  artists: SpotifyArtist[]
  images: Array<{ url: string }>
  external_urls: { spotify: string }
  tracks: SpotifyPagingObject<SpotifyTrack>
}

export interface SpotifyPlaylistItem {
  track?: SpotifyTrack
  item?: SpotifyTrack
  is_local?: boolean
}

export interface SpotifyPlaylist {
  id: string
  name: string
  owner: { display_name?: string }
  images: Array<{ url: string }>
  external_urls: { spotify: string }
  items?: SpotifyPagingObject<SpotifyPlaylistItem>
  tracks?: SpotifyPagingObject<SpotifyPlaylistItem>
}

export interface SpotifyCanvasResponse {
  data?: {
    canvasesList?: Array<{
      canvasUri: string
      explicit: boolean
    }>
  }
}

export interface SpotifyGraphQLTrack {
  uri: string
  name: string
  explicit?: boolean
  contentRating?: { label: string }
  duration?: { totalMilliseconds: number }
  trackDuration?: { totalMilliseconds: number }
  artists?: {
    items: Array<{
      profile?: { name: string }
      name?: string
    }>
  }
  firstArtist?: {
    items: Array<{ profile?: { name: string } }>
  }
  otherArtists?: {
    items: Array<{
      profile?: { name: string }
      name?: string
    }>
  }
  albumOfTrack?: {
    coverArt?: {
      sources: Array<{ url: string }>
    }
  }
  album?: {
    images: Array<{ url: string }>
  }
  externalIds?: { isrc?: string }
}

export interface SpotifyGraphQLSearchResponse {
  searchV2?: {
    tracksV2?: {
      items: Array<{
        item: {
          data: SpotifyGraphQLTrack
        }
      }>
    }
    albumsV2?: {
      items: Array<{
        data: {
          uri: string
          name: string
          artists: {
            items: Array<{ profile: { name: string } }>
          }
          coverArt?: {
            sources: Array<{ url: string }>
          }
        }
      }>
    }
    playlists?: {
      items: Array<{
        data: {
          uri: string
          name: string
          ownerV2?: { data: { name: string } }
          images?: {
            items: Array<{
              sources: Array<{ url: string }>
            }>
          }
        }
      }>
    }
    artists?: {
      items: Array<{
        data: {
          uri: string
          profile: { name: string }
          visuals?: {
            avatarImage?: {
              sources: Array<{ url: string }>
            }
          }
        }
      }>
    }
  }
}

export interface SpotifyGraphQLAlbumResponse {
  albumUnion?: {
    __typename: string
    name: string
    coverArt?: { sources: Array<{ url: string }> }
    tracksV2: {
      totalCount: number
      items: Array<{
        track: SpotifyGraphQLTrack
      }>
    }
  }
}

export interface SpotifyGraphQLPlaylistResponse {
  playlistV2?: {
    __typename: string
    name: string
    ownerV2?: { data?: { name?: string | null } | null } | null
    images?: {
      items?: Array<{
        sources?: Array<{
          url: string
          width?: number | null
          height?: number | null
        }>
      }>
    } | null
    content: {
      totalCount: number
      items: Array<{
        itemV2?: {
          data: SpotifyGraphQLTrack & { is_local?: boolean }
        }
      }>
    }
  }
}

export interface SpotifyGraphQLArtistResponse {
  artistUnion?: {
    __typename: string
    profile: { name: string }
    discography: {
      topTracks: {
        items: Array<{
          track: SpotifyGraphQLTrack
        }>
      }
    }
  }
}

export interface SpotifyGraphQLEpisodeResponse {
  episodeUnionV2?: {
    __typename: string
    id?: string
    name?: string
    duration?: { totalMilliseconds: number }
    coverArt?: {
      sources?: Array<{
        url: string
        width?: number | null
        height?: number | null
      }>
    }
    podcastV2?: {
      data?: {
        name?: string
      }
    }
    audiobookV2?: {
      data?: {
        name?: string
      }
    }
    audio?: {
      items?: Array<{ url: string }>
    }
    contentRating?: {
      label?: string
    }
  }
}

export interface SpotifyGraphQLShowItemData {
  __typename?: string
  id?: string
  name?: string
  uri?: string
  duration?: { totalMilliseconds: number }
  coverArt?: {
    sources?: Array<{
      url: string
      width?: number | null
      height?: number | null
    }>
  }
  podcastV2?: {
    data?: {
      name?: string
    }
  }
  audiobookV2?: {
    data?: {
      name?: string
    }
  }
  audio?: {
    items?: Array<{ url: string }>
  }
  previewPlayback?: {
    audioPreview?: {
      cdnUrl?: string
    }
  }
  audioPreview?: {
    url?: string
  }
  contentRating?: {
    label?: string
  }
}

export interface SpotifyGraphQLShowResponse {
  podcastUnionV2?: {
    __typename: string
    id?: string
    name?: string
    uri?: string
    coverArt?: {
      sources?: Array<{
        url: string
        width?: number | null
        height?: number | null
      }>
    }
    episodesV2?: {
      __typename?: string
      totalCount: number
      pagingInfo?: { nextOffset?: number | null }
      items: Array<{
        uid?: string
        entity?: {
          _uri?: string
          data?: SpotifyGraphQLShowItemData
        }
      }>
    }
    chaptersV2?: {
      __typename?: string
      totalCount: number
      pagingInfo?: { nextOffset?: number | null }
      items: Array<{
        uid?: string
        entity?: {
          _uri?: string
          data?: SpotifyGraphQLShowItemData
        }
      }>
    }
  }
}
