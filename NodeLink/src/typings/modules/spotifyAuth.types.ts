export interface EncodedSpotifySecretEntry {
  secret: string

  version: number
}

export interface SpotifyServerTimeResponse {
  serverTime?: number
}

export interface SpotifyLocalTokenResponse {
  accessToken?: string

  accessTokenExpirationTimestampMs?: number

  [key: string]: unknown
}
