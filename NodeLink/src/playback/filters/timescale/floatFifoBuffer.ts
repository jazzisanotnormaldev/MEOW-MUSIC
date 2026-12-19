export default class FloatFifoBuffer {
  private _channels: number
  private _buffer: Float32Array
  private _startFrame: number
  private _frames: number

  constructor(channels: number) {
    this._channels = channels
    this._buffer = new Float32Array(0)
    this._startFrame = 0
    this._frames = 0
  }

  public get frameCount(): number {
    return this._frames
  }

  public get startFrame(): number {
    return this._startFrame
  }

  public get channels(): number {
    return this._channels
  }

  public get buffer(): Float32Array {
    return this._buffer
  }

  public clear(): void {
    this._buffer = new Float32Array(0)
    this._startFrame = 0
    this._frames = 0
  }

  public destroy(): void {
    // biome-ignore lint/suspicious/noExplicitAny: intentional null to release buffer
    ;(this as any)._buffer = null
    this._frames = 0
  }

  private _startIndex(): number {
    return this._startFrame * this._channels
  }

  private _endIndex(): number {
    return (this._startFrame + this._frames) * this._channels
  }

  private _ensureCapacity(targetFrames: number): void {
    const requiredSamples = targetFrames * this._channels
    if (this._buffer.length < requiredSamples) {
      const next = new Float32Array(requiredSamples)
      if (this._frames > 0) {
        next.set(this._buffer.subarray(this._startIndex(), this._endIndex()))
      }
      this._buffer = next
      this._startFrame = 0
      return
    }

    if (this._startFrame > 0) {
      this._buffer.set(
        this._buffer.subarray(this._startIndex(), this._endIndex())
      )
      this._startFrame = 0
    }
  }

  public push(samples: Float32Array): void {
    const frames = Math.floor(samples.length / this._channels)
    if (frames <= 0) return
    const sampleCount = frames * this._channels
    this._ensureCapacity(this._frames + frames)
    this._buffer.set(samples.subarray(0, sampleCount), this._endIndex())
    this._frames += frames
  }

  public copyTo(
    target: Float32Array,
    startFrame: number,
    frameCount: number
  ): void {
    if (frameCount <= 0) return
    const startIndex = (this._startFrame + startFrame) * this._channels
    const sampleCount = frameCount * this._channels
    target.set(this._buffer.subarray(startIndex, startIndex + sampleCount), 0)
  }

  public discard(frames: number): void {
    if (frames <= 0) return
    if (frames >= this._frames) {
      this.clear()
      return
    }
    this._startFrame += frames
    this._frames -= frames
  }
}
