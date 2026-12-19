import type { SourceHealthMetricPayload } from './sources/sourceHealth.types.ts'

export interface ClientInfo {
  name: string

  version?: string

  url?: string

  codename?: string

  releaseDate?: string
}

export type IPCMessage =
  | {
      type: 'playerEvent'
      payload: {
        sessionId: string
        data: string
      }
    }
  | {
      type: 'workerStats'
      pid: number
      stats: {
        players: number
        playingPlayers: number
        memory?: {
          used: number
          allocated: number
        }
        cpu?: {
          nodelinkLoad: number
        }
        frameStats?: {
          sent: number
          nulled: number
          expected: number
        }
      }
    }
  | {
      type: 'workerFailed'
      payload: {
        workerId: number
        affectedGuilds: string[]
      }
    }
  | {
      type: 'ipBlock'
      ip: string
      durationMs?: number
    }
  | {
      type: 'sourceHealthMetric'
      payload: SourceHealthMetricPayload
    }
  | {
      type: 'pcmAnalysisRequest'
      requestId: string
      pid?: number
      payload: {
        pcmBase64: string
        sampleRate?: number
        trackId?: string
        windowStartMs?: number
        trackLengthMs?: number
      }
    }

export interface Extension {
  method: string

  path: string

  handler: (req: ReqShim, res: ResShim) => void | Promise<void>
}

export type TrackModifier = (
  data: Record<string, string | number | boolean | null>
) => void

export type WebSocketInterceptor = (
  nodelink: Record<string, unknown>,
  socket: Record<string, unknown>,
  data: Record<string, string | number | boolean>,
  clientInfo: ClientInfo
) => Promise<boolean | undefined>

export type AudioInterceptor = (
  pcm: Buffer,
  sampleRate: number,
  channels: number,
  format: string
) => Promise<Buffer>

export type PlayerInterceptor = (player: Record<string, unknown>) => void

export interface ReqShim {
  method?: string

  url?: string

  headers: Record<string, string | string[]>

  socket?: {
    remoteAddress?: string
  }

  on?: (event: string, cb: (...args: (string | Buffer)[]) => void) => void
}

export interface ResShim {
  _status: number

  _headers: Record<string, string | string[]>

  _body: (string | Buffer)[]

  writeHead: (
    status: number,
    headers?: Record<string, string | string[]>
  ) => void

  setHeader: (name: string, value: string | string[]) => void

  getHeader: (name: string) => string | string[] | undefined

  end: (data?: string | Buffer) => void

  write: (data: string | Buffer) => void
}
