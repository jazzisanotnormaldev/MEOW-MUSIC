import { SAMPLE_RATE } from '../../../constants.ts'
import { Waveforms } from './waves.ts'

export default class LFO {
  public phase: number
  private waveform: (phase: number) => number
  private _frequency: number
  private _depth: number

  constructor(waveformName = 'SINE', frequency = 0, depth = 0) {
    this.phase = 0
    const wf = Waveforms[waveformName] ?? Waveforms['SINE']
    this.waveform = (wf as (phase: number) => number) ?? Waveforms['SINE']
    this._frequency = frequency
    this._depth = depth
  }

  public get frequency(): number {
    return this._frequency
  }

  public get depth(): number {
    return this._depth
  }

  public setWaveform(waveformName: string): void {
    const wf = Waveforms[waveformName] ?? Waveforms['SINE']
    this.waveform = (wf as (phase: number) => number) ?? Waveforms['SINE']
  }

  public update(frequency: number, depth: number): void {
    this._frequency = frequency
    this._depth = depth
  }

  public getValue(): number {
    if (this._frequency === 0) {
      return 0
    }
    const value = this.waveform(this.phase)
    this.phase += (2 * Math.PI * this._frequency) / SAMPLE_RATE
    if (this.phase > 2 * Math.PI) {
      this.phase -= 2 * Math.PI
    }
    return value
  }

  public process(): number {
    if (this._depth === 0 || this._frequency === 0) {
      return 1.0
    }
    const lfoValue = this.getValue()
    const normalizedLfo = (lfoValue + 1) / 2

    return 1.0 - this._depth * normalizedLfo
  }
}
