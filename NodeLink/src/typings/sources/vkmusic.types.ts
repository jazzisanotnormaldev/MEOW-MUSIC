export interface VKTokenData {
  access_token: string
  expires: number
  user_id: number
}

export interface VKUserNode {
  id: number
  first_name: string
  last_name: string
  [key: string]: unknown
}

export interface VKAudioNode {
  id: number
  owner_id: number
  artist: string
  title: string
  duration: number
  url?: string
  access_key?: string
  album?: {
    id: number
    thumb?: {
      photo_300?: string
      photo_600?: string
      photo_1200?: string
    }
    images?: Array<{
      url: string
      width: number
      height: number
    }>
  }
  external_ids?: {
    isrc?: string
  }
  [key: string]: unknown
}

export interface VKApiResponse<T> {
  response?: T
  error?: {
    error_code: number
    error_msg: string
    request_params: Array<{ key: string; value: string }>
  }
}

export interface VKAudioList {
  count: number
  items: VKAudioNode[]
}
