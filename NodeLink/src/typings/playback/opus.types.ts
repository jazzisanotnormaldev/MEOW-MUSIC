export type OpusApplication = 'voip' | 'audio' | 'lowdelay'

export interface OpusEncoderInstance {
  encode(buffer: Buffer, frameSize?: number): Buffer

  encodeInto?(buffer: Buffer, output: Buffer): number

  setBitrate(bitrate: number): void

  applyEncoderCTL?(id: number, value: number): void
  applyEncoderCtl?(id: number, value: number): void
  encoderCTL?(id: number, value: number): void

  delete?(): void
}

export interface OpusDecoderInstance {
  decode(buffer: Buffer): Buffer

  decodeInto?(buffer: Buffer, output: Buffer): number

  delete?(): void
}

export interface OpusLibrary {
  name: string

  Encoder: {
    new (
      rate: number,
      channels: number,
      application: number | string
    ): OpusEncoderInstance & OpusDecoderInstance

    Application: Record<string, number | undefined>
  }
}

export interface OpusInstanceResult {
  instance: OpusEncoderInstance | OpusDecoderInstance

  lib: OpusLibrary
}

