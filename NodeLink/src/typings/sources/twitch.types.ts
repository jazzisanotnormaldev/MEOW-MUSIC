export interface TwitchGraphQLOperation {
  operationName: string
  variables: Record<string, unknown>
  query?: string
  extensions?: {
    persistedQuery?: {
      version: number
      sha256Hash: string
    }
  }
  [key: string]: unknown
}

export interface TwitchPlaybackAccessToken {
  value: string
  signature: string
}

export interface TwitchClipNode {
  id: string
  slug: string
  title: string
  broadcaster: {
    id: string
    displayName: string
    login: string
  }
  videoQualities: Array<{
    quality: string
    sourceURL: string
  }>
  thumbnailURL: string
  durationSeconds: number
  playbackAccessToken?: TwitchPlaybackAccessToken
}

export interface TwitchVodNode {
  id: string
  title: string
  owner: {
    id: string
    displayName: string
    login: string
  }
  previewThumbnailURL: string
  lengthSeconds: number
}

export interface TwitchStreamNode {
  id: string
  type: 'live' | 'vodcast' | string
  viewersCount: number
  createdAt: string
}

export interface TwitchGraphQLResponse {
  data?: {
    clip?: TwitchClipNode
    video?: TwitchVodNode
    user?: {
      stream?: TwitchStreamNode
      lastBroadcast: {
        title: string
      }
    }
    streamPlaybackAccessToken?: TwitchPlaybackAccessToken
    videoPlaybackAccessToken?: TwitchPlaybackAccessToken
  }
}
