
declare module '@performanc/pwsl-server' {
  import type { EventEmitter } from 'node:events'
  import type { IncomingMessage } from 'node:http'
  import type { Socket } from 'node:net'

  interface WebsocketConnection extends EventEmitter {
    req: IncomingMessage | null

    socket: Socket | null

    send(data: string | Buffer | ArrayBuffer | ArrayBufferView): boolean

    close(code?: number, reason?: string): boolean

    destroy(): void

    on(event: 'message', listener: (data: string | Buffer) => void): this

    on(
      event: 'close',
      listener: (code: number, reason: string | null) => void
    ): this

    on(event: 'pong', listener: () => void): this

    on(event: string, listener: (...args: unknown[]) => void): this
  }

  export default class WebSocketServer extends EventEmitter {
    constructor()

    handleUpgrade(
      req: IncomingMessage,
      socket: Socket,
      head: Buffer,
      headers: Record<string, string> | null,
      callback: (ws: WebsocketConnection) => void
    ): void
  }
}

declare module '@performanc/voice' {
  import type { EventEmitter } from 'node:events'
  import type { Readable } from 'node:stream'

  export interface VoiceConnectionState {
    status: 'connecting' | 'connected' | 'disconnected' | 'destroyed'
    reason?: string
    code?: number
    closeReason?: string
  }

  export interface VoicePlayerState {
    status: 'idle' | 'playing'
    reason?: string
  }

  export interface VoiceStatistics {
    packetsExpected: number
    packetsSent: number
    packetsLost: number
    [key: string]: number | undefined
  }

  export interface VoiceUdpInfo {
    ssrc?: number
    ip?: string
    port?: number
    secretKey?: Uint8Array | Buffer
  }

  export interface VoiceAudioStream extends EventEmitter {
    pipes?: Readable[]
    statistics?: VoiceStatistics
    setVolume(volume: number): void
    setFilters(filters: unknown): void
    setFadeVolume?(volume: number): void
    fadeTo?(volume: number, durationMs: number, curve?: string): void
    tapeTo?(durationMs: number, type: 'start' | 'stop', curve?: string): void
    scratchTo?(durationMs: number, style: string): void
    checkTapeRampCompleted?(): boolean
    checkScratchEffectCompleted?(): boolean
    getEffectiveRate?(): number
    setLoudnessNormalizer?(enabled: boolean): void
    canStop?: boolean
    destroy(): void
    read?(): unknown
  }

  export interface VoiceConnection extends EventEmitter {
    guildId: string
    userId: string
    channelId?: string | null
    udpInfo?: VoiceUdpInfo | null
    statistics?: VoiceStatistics
    ping: number
    audioStream?: VoiceAudioStream | null
    voiceServer: { token: string; endpoint: string } | null
    stuckTimeout: number

    on(
      event: 'stateChange',
      listener: (
        oldState: VoiceConnectionState | null,
        newState: VoiceConnectionState
      ) => void
    ): this
    on(
      event: 'playerStateChange',
      listener: (
        oldState: VoicePlayerState | null,
        newState: VoicePlayerState
      ) => void
    ): this
    on(event: 'error', listener: (error: Error) => void): this
    on(event: 'stuck', listener: () => void): this
    on(
      event: 'speakStart',
      listener: (userId: string, ssrc: number) => void
    ): this
    on(
      event: 'speakEnd',
      listener: (userId: string, ssrc: number) => void
    ): this
    on(event: string, listener: (...args: unknown[]) => void): this

    play(resource: unknown): VoiceAudioStream | null | undefined
    stop(reason?: string): void
    pause(reason?: string): void
    unpause(reason?: string): void
    destroy(): void
    voiceStateUpdate(state: { session_id: string; channel_id?: string }): void
    voiceServerUpdate(update: {
      token: string
      endpoint: string
      channel_id?: string
    }): void
    connect(callback?: () => void, reconnection?: boolean): void
    getSpeakStream?(ssrc: number): Readable | null

    mlsSession?: { _pendingKeyPackage?: Uint8Array | null }
    ssrcs?: Map<number, { stream?: Readable }>
  }

  export interface JoinVoiceChannelOptions {
    guildId: string
    userId: string
    channelId?: string | null
    encryption?: string | null
  }

  export function joinVoiceChannel(
    options: JoinVoiceChannelOptions
  ): VoiceConnection
  export function getSpeakStream(ssrc: number, guildId: string): Readable | null

  const api: {
    joinVoiceChannel: typeof joinVoiceChannel
    getSpeakStream: typeof getSpeakStream
  }

  export default api
}
