export interface ChannelMixSettings {
  leftToLeft?: number
  leftToRight?: number
  rightToLeft?: number
  rightToRight?: number
  transition?: AnimationTransition
}

export interface TimescaleSettings {
  speed?: number
  pitch?: number
  rate?: number
  transition?: AnimationTransition
}

export interface TremoloSettings {
  frequency?: number
  depth?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface VibratoSettings {
  frequency?: number
  depth?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface EqualizerBand {
  band: number
  gain: number
}

export interface AnimationTransition {
  durationMs: number
  curve?: string
}

export interface EqualizerSettings {
  bands?: EqualizerBand[]
  transition?: AnimationTransition
}

export interface KaraokeSettings {
  level?: number
  monoLevel?: number
  filterBand?: number
  filterWidth?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface EchoSettings {
  delay?: number
  feedback?: number
  mix?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface ReverbSettings {
  roomSize?: number
  damping?: number
  wetLevel?: number
  dryLevel?: number
  width?: number
  mix?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface DistortionSettings {
  sinOffset?: number
  sinScale?: number
  cosOffset?: number
  cosScale?: number
  tanOffset?: number
  tanScale?: number
  offset?: number
  scale?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface RotationSettings {
  rotationHz?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface TesseractSettings {
  rotationHz?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface LowPassSettings {
  smoothing?: number
  targetAlpha?: number
  logSmoothing?: number
  transition?: AnimationTransition
}

export interface HighPassSettings {
  smoothing?: number
  targetAlpha?: number
  transition?: AnimationTransition
}

export interface ChorusSettings {
  rate?: number
  depth?: number
  feedback?: number
  delay?: number
  mix?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface PhaserSettings {
  rate?: number
  depth?: number
  feedback?: number
  delay?: number
  mix?: number
  stages?: number
  minFrequency?: number
  maxFrequency?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface FlangerSettings {
  rate?: number
  depth?: number
  feedback?: number
  delay?: number
  mix?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface SpatialSettings {
  x?: number
  y?: number
  z?: number
  depth?: number
  rate?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface CompressorSettings {
  threshold?: number
  ratio?: number
  attack?: number
  release?: number
  gain?: number
  makeupGain?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface TapeSettings {
  duration?: number
  type?: 'start' | 'stop'
  curve?: string
}

export interface PhonographSettings {
  frequency?: number
  depth?: number
  crackle?: number
  flutter?: number
  room?: number
  micAgc?: number
  drive?: number
  transition?: AnimationTransition
  alpha?: number
}

export interface FilterSettings {
  channelMix?: ChannelMixSettings
  timescale?: TimescaleSettings
  tremolo?: TremoloSettings
  vibrato?: VibratoSettings
  equalizer?: EqualizerSettings
  karaoke?: KaraokeSettings
  echo?: EchoSettings
  reverb?: ReverbSettings
  distortion?: DistortionSettings
  rotation?: RotationSettings
  lowpass?: LowPassSettings
  highpass?: HighPassSettings
  chorus?: ChorusSettings
  phaser?: PhaserSettings
  flanger?: FlangerSettings
  spatial?: SpatialSettings
  compressor?: CompressorSettings
  phonograph?: PhonographSettings
  tape?: TapeSettings
  tesseract?: TesseractSettings
  [key: string]: unknown
}

export interface FilterInstance {
  audioCapabilities?: import('../../playback/processing/audioContract.ts').AudioCapabilities
  priority?: number

  process: (chunk: Buffer) => Buffer
  processFloat32?: (chunk: Buffer) => Buffer

  update?: (settings: FilterSettings) => void

  flush?: () => Buffer
  flushFloat32?: () => Buffer

  isActive?: () => boolean

  destroy?: () => void
}

export type FilterClass = new () => FilterInstance

export interface FiltersManagerContext {
  extensions?: {
    filters?: Map<string, FilterInstance>
  } & Record<string, unknown>
}
