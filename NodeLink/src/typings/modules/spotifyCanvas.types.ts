export interface SpotifyCanvasVarintResult {
  val: number

  next: number
}

export interface SpotifyCanvasArtist {
  artistUri: string

  artistName: string

  artistImgUrl: string
}

export interface SpotifyCanvasEntry {
  id: string

  canvasUrl: string

  trackUri: string

  artist: SpotifyCanvasArtist

  canvasUri: string
}

export interface SpotifyCanvasDecodedResponse {
  canvasesList: SpotifyCanvasEntry[]
}

export interface SpotifyCanvasFetchResult {
  data: SpotifyCanvasDecodedResponse
}
