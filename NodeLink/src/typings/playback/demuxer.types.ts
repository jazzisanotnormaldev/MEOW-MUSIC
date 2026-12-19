import type { Transform } from 'node:stream'

export interface WebmTrackInfo {
  number?: number

  type?: number
}

export interface WebmTagReadResult {
  offset?: number

  _skipUntil?: bigint
}

export interface FlvTagInfo {
  type: number

  size: number
}

export interface WebmOpusDemuxerLike extends Transform {
  on(event: 'head', listener: (header: Buffer) => void): this

  on(event: 'data', listener: (packet: Buffer) => void): this

  on(event: 'error', listener: (err: Error) => void): this
}
