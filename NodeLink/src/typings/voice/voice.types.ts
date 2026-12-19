import type { Buffer } from 'node:buffer'
import type { Readable } from 'node:stream'
import type { VoiceConnection } from '@performanc/voice'
import type { Decoder as OpusDecoder } from '../../playback/opus/Opus.ts'

export interface ResolvedVoiceFormat {
  name: string
  code: number
}

export interface ParsedVoiceFrameHeader {
  op: number
  format: number
  guildId: string
  userId: string
  ssrc: number
  timestamp: number
  payloadOffset: number
}

export interface VoiceRelayOptions {
  enabled: boolean
  format?: string
  sendFrame: (frame: Buffer) => void
  logger?: (level: string, module: string, message: string) => void
}

export interface VoiceRelay {
  attach: (connection: VoiceConnection, guildId: string) => void
  detach: (connection: VoiceConnection) => void
}

export interface ActiveStreamEntry {
  stream: Readable
  dataStream: Readable | OpusDecoder
  decoder: OpusDecoder | null
  formatCode: number
  onData: (chunk: Buffer) => void
  onEnd: () => void
  onError: (err: Error) => void
  userId: string
}

export type ExtendedVoiceConnection = VoiceConnection & {
  _voiceRelayAttached?: boolean
  _voiceRelaySpeakStart?: (userId: string, ssrc: number) => void
  _voiceRelaySpeakEnd?: (userId: string, ssrc: number) => void
}
