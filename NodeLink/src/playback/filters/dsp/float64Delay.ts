export class Float64DelayLine {
  private buffer: Float64Array | null
  private readonly size: number
  private writeIndex: number

  constructor(size: number) {
    this.size = Math.max(1, Math.ceil(size))
    this.buffer = new Float64Array(this.size)
    this.writeIndex = 0
  }

  public write(sample: number): void {
    const buf = this.buffer
    if (!buf) return
    buf[this.writeIndex] = sample
    this.writeIndex = (this.writeIndex + 1) % this.size
  }

  public read(delayInSamples: number): number {
    if (delayInSamples <= 0) {
      const idx = (this.writeIndex - 1 + this.size) % this.size
      return this.buffer?.[idx] ?? 0
    }

    const clamped = Math.min(delayInSamples, this.size - 1)
    const intDelay = Math.floor(clamped)
    const frac = clamped - intDelay

    const idx0 = (this.writeIndex - intDelay - 1 + this.size * 2) % this.size
    const idx1 = (idx0 - 1 + this.size) % this.size

    const s0 = this.buffer?.[idx0] ?? 0
    const s1 = this.buffer?.[idx1] ?? 0

    return s0 + frac * (s1 - s0)
  }

  public clear(): void {
    this.buffer?.fill(0)
  }

  public destroy(): void {
    this.buffer = null
  }
}
