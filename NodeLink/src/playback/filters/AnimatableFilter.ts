import type {
  AnimationTransition,
  FilterSettings
} from '../../typings/playback/filters.types.ts'
import { BaseFilter } from './BaseFilter.ts'

export type AnimationCurve = 'linear' | 'exponential' | 'sinusoidal'

const SUPPORTED_CURVES = new Set<AnimationCurve>([
  'linear',
  'exponential',
  'sinusoidal'
])

interface AnimationState {
  elapsedMs: number
  durationMs: number
  curve: AnimationCurve
}

export abstract class AnimatableFilter extends BaseFilter {
  private animation: AnimationState | null = null
  private startConfig: Record<string, number> = {}
  private targetConfig: Record<string, number> = {}
  protected currentConfig: Record<string, number> = {}

  protected applyAnimatedUpdate(
    settings: FilterSettings,
    configKey: string,
    defaults: Record<string, number>
  ): void {
    const rawConfig = (settings[configKey] as Record<string, unknown>) || {}
    const newTarget: Record<string, number> = {}

    for (const key of Object.keys(defaults)) {
      if (typeof rawConfig[key] === 'number') {
        newTarget[key] = rawConfig[key] as number
      } else if (this.currentConfig[key] !== undefined) {
        newTarget[key] = this.currentConfig[key]
      } else {
        newTarget[key] = defaults[key] as number
      }
    }

    const transition = rawConfig.transition as AnimationTransition | undefined

    if (rawConfig._disabled === true) {
      for (const key of Object.keys(defaults)) {
        newTarget[key] = defaults[key] as number
      }
    }

    if (
      transition &&
      typeof transition.durationMs === 'number' &&
      transition.durationMs > 0
    ) {
      this.animation = {
        durationMs: transition.durationMs,
        elapsedMs: 0,
        curve: SUPPORTED_CURVES.has(transition.curve as AnimationCurve)
          ? (transition.curve as AnimationCurve)
          : 'sinusoidal'
      }
      this.startConfig = { ...this.currentConfig }
      for (const key of Object.keys(defaults)) {
        if (this.startConfig[key] === undefined) {
          this.startConfig[key] = defaults[key] as number
          this.currentConfig[key] = defaults[key] as number
        }
      }
      this.targetConfig = newTarget
    } else {
      this.animation = null
      this.currentConfig = { ...newTarget }
      this.targetConfig = { ...newTarget }
      this.onConfigChanged(this.currentConfig)
    }
  }

  protected processAnimation(
    sampleRate: number,
    chunkLength: number,
    channels: number,
    sampleFormat: 's16le' | 'f32le' = 's16le'
  ): void {
    if (!this.animation) return

    const numSamples = chunkLength / (sampleFormat === 'f32le' ? 4 : 2)
    const numFrames = numSamples / channels
    const chunkDurationMs = (numFrames / sampleRate) * 1000

    this.animation.elapsedMs += chunkDurationMs

    if (this.animation.elapsedMs >= this.animation.durationMs) {
      this.animation = null
      this.currentConfig = { ...this.targetConfig }
      this.onConfigChanged(this.currentConfig)
      return
    }

    const t = this.animation.elapsedMs / this.animation.durationMs
    const curveT = this._getCurveValue(t, this.animation.curve)

    for (const key of Object.keys(this.targetConfig)) {
      const start = this.startConfig[key] ?? 0
      const target = this.targetConfig[key] ?? 0
      this.currentConfig[key] = start + (target - start) * curveT
    }

    this.onConfigChanged(this.currentConfig)
  }

  private _getCurveValue(t: number, curve: AnimationCurve): number {
    switch (curve) {
      case 'linear':
        return t
      case 'exponential':
        return t * t
      case 'sinusoidal':
        return (1 - Math.cos(t * Math.PI)) / 2
      default:
        return t
    }
  }

  protected abstract onConfigChanged(config: Record<string, number>): void

  protected abstract isConfigActive(config: Record<string, number>): boolean

  public isActive(): boolean {
    if (this.animation) return true
    return this.isConfigActive(this.currentConfig)
  }
}
