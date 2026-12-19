export interface DuckingConfig {
  enabled: boolean
  duration: number
  targetVolume: number
  curve: string
}

export interface DuckingStreamControl {
  fadeTo: (volume: number, durationMs: number, curve?: string) => void
}
