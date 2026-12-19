export default class DelayLine {
  private buffer: Buffer | null
  private size: number
  private writeIndex: number

  constructor(size: number) {
    this.buffer = Buffer.alloc(size * 2)
    this.size = size
    this.writeIndex = 0
  }

  public write(sample: number): void {
    this.buffer?.writeInt16LE(sample, this.writeIndex * 2)
    this.writeIndex = (this.writeIndex + 1) % this.size
  }

  public read(delayInSamples: number): number {
    const safeDelay = Math.max(
      0,
      Math.min(Math.floor(delayInSamples), this.size - 1)
    )
    const readIndex = (this.writeIndex - safeDelay + this.size) % this.size

    return this.buffer?.readInt16LE(readIndex * 2) ?? 0
  }

  public clear(): void {
    this.buffer?.fill(0)
  }

  public destroy(): void {
    this.buffer = null
  }
}
