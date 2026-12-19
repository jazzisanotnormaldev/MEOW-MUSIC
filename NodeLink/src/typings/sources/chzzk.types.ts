
export interface ChzzkApiResponse<T> {
  code: number
  message: string | null
  content: T | null
}

export interface ChzzkLiveChannel {
  channelId: string
  channelName: string
  channelImageUrl?: string
  verifiedMark?: boolean
  verifiedMarkType?: string
  officialChannel?: boolean
}

export interface ChzzkEncodingTrack {
  encodingTrackId: string
  path?: string
  videoProfile?: string
  audioProfile?: string
  videoCodec?: string
  audioCodec?: string
  videoBitRate?: number
  audioBitRate?: number
  audioOnly?: boolean
  audioSamplingRate?: number
  audioChannel?: number
}

export interface ChzzkMediaEntry {
  mediaId: string
  protocol: string
  path: string
  latency?: string
  encodingTrack?: ChzzkEncodingTrack[]
}

export interface ChzzkLivePlaybackJson {
  meta?: {
    videoId?: string
    streamSeq?: number
    liveId?: string
    paidLive?: boolean
  }
  media?: ChzzkMediaEntry[]
  thumbnail?: {
    snapshotThumbnailTemplate?: string
    types?: string[]
  }
}

export interface ChzzkLiveDetail {
  liveId: number | string
  liveTitle: string
  status: 'OPEN' | 'CLOSE' | string
  liveImageUrl?: string
  defaultThumbnailImageUrl?: string
  concurrentUserCount?: number
  accumulateCount?: number
  openDate?: string
  closeDate?: string
  adult?: boolean
  livePlaybackJson?: string | ChzzkLivePlaybackJson
  channel?: ChzzkLiveChannel
}

export interface ChzzkVideoDetail {
  videoNo: number
  videoId: string
  videoTitle: string
  videoType?: string
  publishDate?: string
  thumbnailImageUrl?: string
  duration?: number
  readCount?: number
  inKey?: string
  vodStatus?: string
  liveRewindPlaybackJson?: string | ChzzkLivePlaybackJson | null
  channel?: ChzzkLiveChannel
}

export interface ChzzkClipDetail {
  clipUID: string
  videoId?: string
  clipTitle: string
  thumbnailImageUrl?: string
  duration?: number
  adult?: boolean
  channelName?: string
  ownerChannel?: ChzzkLiveChannel
}

export interface ChzzkClipPlayInfo {
  contentType?: string
  contentId?: string
  videoId?: string
  inKey?: string
  vodStatus?: string
  contentTitle?: string
  ownerChannel?: ChzzkLiveChannel
}

export interface ChzzkSearchLiveItem {
  live?: {
    liveTitle?: string
    liveImageUrl?: string
    defaultThumbnailImageUrl?: string
    concurrentUserCount?: number
    openDate?: string
    adult?: boolean
  }
  channel?: ChzzkLiveChannel
}

export interface ChzzkSearchVideoItem {
  video?: {
    videoNo?: number
    videoId?: string
    videoTitle?: string
    thumbnailImageUrl?: string
    duration?: number
    readCount?: number
    publishDateAt?: number
  }
  channel?: ChzzkLiveChannel
}

export interface ChzzkChannelDetail {
  channelId: string
  channelName: string
  channelImageUrl?: string
  verifiedMark?: boolean
  channelDescription?: string
  followerCount?: number
  openLive?: boolean
}
