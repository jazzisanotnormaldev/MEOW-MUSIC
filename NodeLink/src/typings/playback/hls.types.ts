import type { Readable } from 'node:stream'

export interface HLSSegmentKey {
  method?: string
  uri?: string
  iv?: Buffer
}

export interface HLSSegmentMap {
  uri?: string
  byteRange?: HLSByteRange | null
}

export interface HLSByteRange {
  length: number
  offset: number
}

export interface HLSSegment {
  url: string
  duration: number
  key: HLSSegmentKey | null
  map: HLSSegmentMap | null
  byteRange: HLSByteRange | null
  sequence: number
  discontinuity: boolean
}

export interface HLSVariant {
  url: string
  bandwidth: number
  codecs?: string
  audio?: string
}

export interface HLSAudioRendition {
  uri?: string
  groupid?: string
  language?: string
  name?: string
  default?: string
  autoselect?: string
}

export interface HLSMasterPlaylist {
  isMaster: true
  variants: HLSVariant[]
  audioGroups: Record<string, HLSAudioRendition[]>
}

export interface HLSMediaPlaylist {
  isMaster: false
  mediaSequence: number
  targetDuration: number
  isLive: boolean
  segments: HLSSegment[]
}

export type HLSPlaylist = HLSMasterPlaylist | HLSMediaPlaylist

export type HLSFetchStrategy = 'segmented' | 'streaming' | 'sequential'

export interface HLSHandlerOptions {
  highWaterMark?: number
  headers?: Record<string, string>
  localAddress?: string | null
  proxy?: {
    url: string
    username?: string
    password?: string
  } | null
  network?: {
    proxy?: {
      url: string
      username?: string
      password?: string
    } | null
  }
  onResolveUrl?: ((url: string) => Promise<string | null>) | null
  strategy?: HLSFetchStrategy
  type?: string
  startTime?: number
}

export interface HLSSegmentFetchResult {
  segment: HLSSegment
  data?: Buffer
  stream?: Readable
}

export interface SegmentFetcherOptions {
  headers?: Record<string, string>
  localAddress?: string | null
  proxy?: {
    url: string
    username?: string
    password?: string
  } | null
  network?: {
    proxy?: {
      url: string
      username?: string
      password?: string
    } | null
  }
  onResolveUrl?: ((url: string) => Promise<string | null>) | null
}

export interface FetchSegmentOptions {
  stream?: boolean
}

export interface HLSAttributes {
  type?: string
  groupid?: string
  bandwidth?: string
  codecs?: string
  audio?: string
  uri?: string
  iv?: string | Buffer
  [key: string]: string | Buffer | undefined
}

export interface HLSByteRangeInfo {
  length: number
  offset: number
}
