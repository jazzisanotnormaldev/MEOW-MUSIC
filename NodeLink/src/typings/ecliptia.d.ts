declare module '@ecliptia/seekable-stream' {
  import type { Readable } from 'node:stream'

  export class SeekError extends Error {
    code?: string
  }

  export interface SeekMeta {
    codec?: {
      container?: string
    }
  }

  export interface SeekResult {
    stream: Readable
    meta: SeekMeta
  }

  export interface SeekCustomResponse extends Readable {
    statusCode?: number
    headers?: Record<string, string | string[] | number | undefined>
    resume?: () => void
  }

  export type SeekCustomRequestFn = (
    url: string | URL,
    options: {
      method?: string
      headers?: Record<string, string>
    }
  ) => Promise<SeekCustomResponse>

  export function seekableStream(
    url: string,
    startTime: number,
    endTime?: number,
    httpHeaders?: Record<string, unknown>,
    customRequestFn?: SeekCustomRequestFn
  ): Promise<SeekResult>
}

declare module '@ecliptia/faad2-wasm/faad2_node_decoder.js' {
  export default class FAAD2NodeDecoder {
    constructor()
  }
}
