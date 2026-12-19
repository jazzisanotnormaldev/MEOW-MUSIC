export interface BilibiliVideoPage {
  cid: number
  page: number
  from: string
  part: string
  duration: number
  vid: string
  weblink: string
  dimension: {
    width: number
    height: number
    rotate: number
  }
}

export interface BilibiliVideoData {
  aid: number
  bvid: string
  cid: number
  title: string
  pubdate: number
  desc: string
  pic: string
  duration: number
  owner: {
    mid: number
    name: string
    face: string
  }
  pages?: BilibiliVideoPage[]
  [key: string]: unknown
}

export interface BilibiliBangumiEpisode {
  id: number
  aid: number
  bvid: string
  cid: number
  title: string
  long_title: string
  duration: number
  link: string
  cover: string
  [key: string]: unknown
}

export interface BilibiliBangumiData {
  season_id: number
  season_title: string
  cover: string
  episodes: BilibiliBangumiEpisode[]
  [key: string]: unknown
}

export interface BilibiliAudioData {
  id: number
  title: string
  cover: string
  duration: number
  uname: string
  [key: string]: unknown
}

export interface BilibiliApiResponse<T> {
  code: number
  message: string
  ttl?: number
  data?: T
  result?: T
  msg?: string
}

export interface BilibiliWbiImg {
  img_url: string
  sub_url: string
}

export interface BilibiliPlayurlData {
  durl?: Array<{
    url: string
    size: number
    length: number
  }>
  dash?: {
    duration: number
    audio?: Array<{
      id: number
      base_url: string
      backup_url?: string[]
      bandwidth: number
    }>
    video?: Array<{
      id: number
      base_url: string
      backup_url?: string[]
      bandwidth: number
    }>
  }
}
