import { Transform, type TransformCallback } from 'node:stream'

interface SilenceDetectorOptions {
  sampleRate?: number
  channels?: number
  thresholdDb?: number
  sampleFormat?: 's16le' | 'f32le'
}

export class SilenceDetector extends Transform {
  private readonly thresholdLinear: number
  private _smoothedRms = 0
  private readonly _alpha: number
  private _silentStreak = 0
  private readonly _silentStreakThreshold: number
  private readonly sampleFormat: 's16le' | 'f32le'
  private readonly bytesPerSample: number

  constructor(options: SilenceDetectorOptions = {}) {
    super()
    const thresholdDb = options.thresholdDb ?? -40
    this.thresholdLinear = 10 ** (thresholdDb / 20)
    this.sampleFormat = options.sampleFormat ?? 's16le'
    this.bytesPerSample = this.sampleFormat === 'f32le' ? 4 : 2
    this._alpha = 0.15
    this._silentStreakThreshold = 25
  }

  public getRMS(): number {
    return this._smoothedRms
  }

  public isSilent(): boolean {
    return this._silentStreak >= this._silentStreakThreshold
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback
  ): void {
    if (chunk.length === 0) {
      this.push(chunk)
      callback()
      return
    }

    if (chunk.length % this.bytesPerSample !== 0) {
      callback(
        new RangeError(
          `SilenceDetector input is not aligned to ${this.sampleFormat} samples`
        )
      )
      return
    }
    const samples = chunk.length / this.bytesPerSample
    if (samples > 0) {
      let sumSquares = 0
      for (let i = 0; i < samples; i++) {
        const s =
          this.sampleFormat === 'f32le'
            ? chunk.readFloatLE(i * 4)
            : chunk.readInt16LE(i * 2) / 32768
        sumSquares += s * s
      }
      const instantRms = Math.sqrt(sumSquares / samples)

      this._smoothedRms =
        this._alpha * instantRms + (1 - this._alpha) * this._smoothedRms
    }

    if (this._smoothedRms <= this.thresholdLinear) {
      this._silentStreak++
    } else {
      this._silentStreak = 0
    }

    this.push(chunk)
    callback()
  }
}
