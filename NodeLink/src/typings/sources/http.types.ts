import type { TrackInfo } from './source.types.ts'

export interface IcyMetadataPayload {
  raw: string

  streamTitle: string | null

  streamUrl: string | null

  fields: Record<string, string>
}

export interface IcyMetadataHeaders {
  name: string | null

  description: string | null

  genre: string | null

  url: string | null

  bitrate: string | null
}

export interface HttpResolvedPluginInfo {
  bitrate: number

  genre: string

  stationUrl: string

  artworkUrl: string | null

  icyBr: string

  audioInfo: string
}

export interface HttpResolvedTrackData {
  encoded: string

  info: TrackInfo

  pluginInfo: HttpResolvedPluginInfo
}

export interface IcyMetadataEventPayload {
  metadata: IcyMetadataPayload

  icy: IcyMetadataHeaders

  receivedAt: number
}
