export interface DASHRepresentation {
  id: string
  codecs: string
  bandwidth: number
  audioSamplingRate: number
  initUrl: string
  mediaTemplate: string
  startNumber: number
  segments: Array<{ duration: number; repeat: number }>
}

export interface DASHHandlerOptions {
  localAddress?: string
  startTime?: number
  expectedDuration?: number
  headers?: Record<string, string>
  proxy?: {
    host: string
    port: number
    auth?: { username: string; password: string }
  }
}

export interface DASHSegmentResult {
  data: Buffer
  error?: string
  statusCode?: number
}
