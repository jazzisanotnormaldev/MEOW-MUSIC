import FloatFifoBuffer from './floatFifoBuffer.ts'

const DEFAULT_FRAME_SIZE = 1024
const DEFAULT_OVERLAP = 256
const DEFAULT_SEARCH = 128

const concatFloat32 = (chunks: Float32Array[]): Float32Array => {
  if (chunks.length === 0) return new Float32Array(0)
  if (chunks.length === 1 && chunks[0]) return chunks[0]

  let total = 0
  for (const chunk of chunks) total += chunk.length
  const output = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

export default class TimeStretch {
  private sampleRate: number
  private channels: number
  private frameSize: number
  private overlap: number
  private search: number
  private _analysisHop: number
  private _tempo = 1.0
  private _inputPos = 0
  private _prevOverlap: Float32Array | null = null
  private _buffer: FloatFifoBuffer

  constructor({
    sampleRate,
    channels,
    frameSize = DEFAULT_FRAME_SIZE,
    overlap = DEFAULT_OVERLAP,
    search = DEFAULT_SEARCH
  }: {
    sampleRate: number
    channels: number
    frameSize?: number
    overlap?: number
    search?: number
  }) {
    this.sampleRate = sampleRate
    this.channels = channels
    this.frameSize = frameSize
    this.overlap = Math.min(overlap, frameSize - 1)
    this.search = Math.max(0, Math.floor(search))

    this._analysisHop = this.frameSize - this.overlap
    this._buffer = new FloatFifoBuffer(channels)
  }

  public setTempo(tempo: number): void {
    this._tempo = tempo
  }

  public reset(): void {
    this._buffer.clear()
    this._inputPos = 0
    this._prevOverlap = null
  }

  public destroy(): void {
    this._buffer.destroy()
    this._prevOverlap = null
  }

  public process(samples: Float32Array): Float32Array {
    if (samples && samples.length > 0) {
      this._buffer.push(samples)
    }
    return this._drain(false)
  }

  public flush(): Float32Array {
    const output = this._drain(false)
    const start = this._selectStart(true)
    if (start === null) {
      const chunks: Float32Array[] = [output]
      if (this._prevOverlap) chunks.push(this._prevOverlap)
      const fallback = concatFloat32(chunks)
      this.reset()
      return fallback
    }

    const segment = this._readSegment(start, true)
    if (!segment) {
      const chunks: Float32Array[] = [output]
      if (this._prevOverlap) chunks.push(this._prevOverlap)
      const fallback = concatFloat32(chunks)
      this.reset()
      return fallback
    }
    const mixed = this._mixSegment(segment)
    const combined = concatFloat32([output, mixed])
    this.reset()
    return combined
  }

  private _drain(allowPartial: boolean): Float32Array {
    const outputChunks: Float32Array[] = []

    while (true) {
      const start = this._selectStart(allowPartial)
      if (start === null) break

      const segment = this._readSegment(start, allowPartial)
      if (!segment) break

      const mixed = this._mixSegment(segment)
      const emitFrames = allowPartial ? this.frameSize : this._analysisHop
      outputChunks.push(mixed.subarray(0, emitFrames * this.channels))
      this._advance()

      if (allowPartial) break
    }

    return concatFloat32(outputChunks)
  }

  private _selectStart(allowPartial: boolean): number | null {
    const available = this._buffer.frameCount
    if (this._prevOverlap === null) {
      if (available < this.frameSize && !allowPartial) return null
      if (available === 0) return null
      return 0
    }

    const expected = this._inputPos
    const minStart = Math.max(0, Math.floor(expected - this.search))
    const maxStart = Math.min(
      Math.floor(expected + this.search),
      available - this.frameSize
    )

    if (maxStart < minStart) {
      if (!allowPartial) return null
      return Math.max(0, available - this.frameSize)
    }

    let bestStart = minStart
    let bestScore = Number.NEGATIVE_INFINITY
    for (let start = minStart; start <= maxStart; start++) {
      const score = this._correlation(start)
      if (score > bestScore) {
        bestScore = score
        bestStart = start
      }
    }

    return bestStart
  }

  private _correlation(startFrame: number): number {
    const overlapSamples = this.overlap * this.channels
    const base = (this._buffer.startFrame + startFrame) * this.channels
    const samples = this._buffer.buffer
    const prev = this._prevOverlap

    let score = 0
    if (prev) {
      for (let i = 0; i < overlapSamples; i++) {
        score += (prev[i] ?? 0) * (samples[base + i] ?? 0)
      }
    }
    return score
  }

  private _readSegment(
    startFrame: number,
    allowPartial: boolean
  ): Float32Array | null {
    const available = this._buffer.frameCount - startFrame
    if (available <= 0) return null

    const framesToCopy = Math.min(this.frameSize, available)
    const segment = new Float32Array(this.frameSize * this.channels)
    this._buffer.copyTo(segment, startFrame, framesToCopy)

    if (framesToCopy < this.frameSize && !allowPartial) return null
    return segment
  }

  private _mixSegment(segment: Float32Array): Float32Array {
    const mixed = new Float32Array(segment.length)
    const prev = this._prevOverlap

    if (!prev) {
      mixed.set(segment)
    } else {
      const overlapSamples = this.overlap * this.channels
      for (let i = 0; i < overlapSamples; i++) {
        const frameIndex = Math.floor(i / this.channels)
        const fadeIn = this.overlap > 1 ? frameIndex / (this.overlap - 1) : 1
        const fadeOut = 1 - fadeIn
        mixed[i] = (prev[i] ?? 0) * fadeOut + (segment[i] ?? 0) * fadeIn
      }
      mixed.set(segment.subarray(overlapSamples), overlapSamples)
    }

    const overlapStart = this._analysisHop * this.channels
    this._prevOverlap = new Float32Array(this.overlap * this.channels)
    this._prevOverlap.set(
      mixed.subarray(overlapStart, overlapStart + this._prevOverlap.length)
    )

    return mixed
  }

  private _advance(): void {
    const inputHop = this._analysisHop * this._tempo
    this._inputPos += inputHop

    const discard = Math.min(
      this._buffer.frameCount,
      Math.max(0, Math.floor(this._inputPos) - this.search)
    )
    if (discard > 0) {
      this._buffer.discard(discard)
      this._inputPos -= discard
    }
  }
}
