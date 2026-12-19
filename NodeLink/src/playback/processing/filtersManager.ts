import {
  Transform,
  type TransformCallback,
  type TransformOptions
} from 'node:stream'
import type {
  FilterClass,
  FilterInstance,
  FilterSettings,
  FiltersManagerContext
} from '../../typings/playback/filters.types.ts'
import type { FiltersState } from '../../typings/playback/player.types.ts'
import type { IFiltersManager } from '../../typings/playback/processing.types.ts'
import ChannelMix from '../filters/channelMix.ts'
import Chorus from '../filters/chorus.ts'
import Compressor from '../filters/compressor.ts'
import Distortion from '../filters/distortion.ts'
import Echo from '../filters/echo.ts'
import Equalizer from '../filters/equalizer.ts'
import Flanger from '../filters/flanger.ts'
import Highpass from '../filters/highpass.ts'
import Karaoke from '../filters/karaoke.ts'
import Lowpass from '../filters/lowpass.ts'
import Phaser from '../filters/phaser.ts'
import Phonograph from '../filters/phonograph.ts'
import Reverb from '../filters/reverb.ts'
import Rotation from '../filters/rotation.ts'
import Spatial from '../filters/spatial.ts'
import Tesseract from '../filters/tesseract.ts'
import Timescale from '../filters/timescale.ts'
import Tremolo from '../filters/tremolo.ts'
import Vibrato from '../filters/vibrato.ts'
import type { AudioProcessingMode } from './audioContract.ts'
import { assertAudioCapabilities } from './audioContract.ts'

const FILTER_CLASSES: Record<string, FilterClass> = {
  tremolo: Tremolo,
  vibrato: Vibrato,
  lowpass: Lowpass,
  highpass: Highpass,
  rotation: Rotation,
  karaoke: Karaoke,
  distortion: Distortion,
  channelMix: ChannelMix,
  equalizer: Equalizer,
  chorus: Chorus,
  compressor: Compressor,
  echo: Echo,
  phaser: Phaser,
  timescale: Timescale,
  spatial: Spatial,
  reverb: Reverb,
  flanger: Flanger,
  phonograph: Phonograph,
  tesseract: Tesseract
}
const CANONICAL_KEY_MAP: Record<string, string> = {}
for (const key in FILTER_CLASSES) {
  CANONICAL_KEY_MAP[key.toLowerCase()] = key
}

export class FiltersManager extends Transform implements IFiltersManager {
  private readonly nodelink: FiltersManagerContext

  private activeFilters: FilterInstance[]

  private filterInstances: Record<string, FilterInstance>
  private readonly processingMode: AudioProcessingMode
  private consumedBytes = 0
  private completedInitialUpdate = false

  public bypass = false

  constructor(
    nodelink: FiltersManagerContext,
    initialFilters: FiltersState = {},
    options: TransformOptions = {},
    processingMode: AudioProcessingMode = 'legacy'
  ) {
    super(options)
    this.nodelink = nodelink
    this.processingMode = processingMode
    this.activeFilters = []
    this.filterInstances = {}

    if (this.nodelink.extensions?.filters) {
      for (const [name, filter] of this.nodelink.extensions.filters) {
        this.filterInstances[name] = filter
      }
    }

    this.update(initialFilters)
  }

  update(filters: FiltersState | FilterSettings): void {
    const settings = this._normalizeFilters(filters)

    const normalizedSettings: Record<string, unknown> = {}
    for (const name in settings) {
      const canonical =
        CANONICAL_KEY_MAP[name.toLowerCase()] ?? name.toLowerCase()
      normalizedSettings[canonical] = (settings as Record<string, unknown>)[
        name
      ]
    }

    if (this.processingMode === 'protected') {
      this._updateProtected(normalizedSettings)
      this.completedInitialUpdate = true
      return
    }

    const updatedKeys = new Set<string>()

    for (const name in normalizedSettings) {
      const config = normalizedSettings[name]
      if (!config) continue

      updatedKeys.add(name)

      if (FILTER_CLASSES[name] && !this.filterInstances[name]) {
        this.filterInstances[name] = new FILTER_CLASSES[name]()
      }

      const instance = this.filterInstances[name]
      if (instance?.update) {
        instance.update(normalizedSettings as FilterSettings)
      }
    }

    this.activeFilters = []
    for (const name in this.filterInstances) {
      const instance = this.filterInstances[name]
      if (!instance) continue

      if (updatedKeys.has(name)) {
        this.activeFilters.push(instance)
      } else if (instance.isActive?.()) {
        this.activeFilters.push(instance)
      } else if (FILTER_CLASSES[name]) {
        delete this.filterInstances[name]
      }
    }

    this.activeFilters.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
    this.completedInitialUpdate = true
  }

  private _updateProtected(settings: Record<string, unknown>): void {
    const updatedKeys = new Set<string>()
    const staged = { ...this.filterInstances }
    const replaced: FilterInstance[] = []

    for (const [name, config] of Object.entries(settings)) {
      if (!config) continue
      updatedKeys.add(name)
      const Filter = FILTER_CLASSES[name]
      const existing = this.filterInstances[name]
      if (!Filter && existing && this.completedInitialUpdate) {
        throw new Error(
          `Protected mode cannot atomically update extension filter '${name}' while it is active; recreate the audio resource to apply the change`
        )
      }
      const candidate = Filter ? new Filter() : existing
      const capabilities = candidate?.audioCapabilities
      if (!capabilities)
        throw new Error(
          `Protected mode rejected filter '${name}' without an explicit Float32/amplitude capability declaration`
        )
      assertAudioCapabilities(capabilities)
      const deliberateBound =
        capabilities.amplitudeBehavior === 'bounded' &&
        capabilities.amplitudeBounds.intentional
      if (
        !capabilities.sampleFormats.includes('f32le') ||
        (capabilities.amplitudeBehavior !== 'preserves-headroom' &&
          !deliberateBound)
      ) {
        throw new Error(
          `Protected mode requires filter '${name}' to accept f32le and preserve headroom or declare intentional amplitude shaping`
        )
      }
      if (!candidate?.processFloat32)
        throw new Error(
          `Protected mode filter '${name}' declares Float32 support without a processFloat32 implementation`
        )
      if (Filter) {
        candidate.update?.(settings as FilterSettings)
        staged[name] = candidate
        if (existing) replaced.push(existing)
      } else if (candidate) {
        candidate.update?.(settings as FilterSettings)
      }
    }

    const active: FilterInstance[] = []
    for (const [name, instance] of Object.entries(staged)) {
      if (!instance) continue
      if (updatedKeys.has(name) || instance.isActive?.()) active.push(instance)
    }
    active.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))

    this.filterInstances = staged
    this.activeFilters = active
    for (const instance of replaced) instance.destroy?.()
  }

  process(chunk: Buffer): Buffer {
    if (this.bypass) return chunk
    if (this.activeFilters.length === 0) return chunk

    let processed = chunk
    for (const filter of this.activeFilters) {
      if (filter.isActive?.() === false) continue
      if (this.processingMode === 'protected') {
        if (!filter.processFloat32)
          throw new Error('Protected filter has no Float32 processor')
        processed = filter.processFloat32(processed)
      } else {
        processed = filter.process(processed)
      }
    }
    return processed
  }

  flush(): Buffer {
    const flushedChunks: Buffer[] = []
    let totalLength = 0

    for (const filter of this.activeFilters) {
      const flush =
        this.processingMode === 'protected'
          ? (filter.flushFloat32 ?? filter.flush)
          : filter.flush
      if (flush) {
        const flushed = flush.call(filter)
        if (flushed && flushed.length > 0) {
          flushedChunks.push(flushed)
          totalLength += flushed.length
        }
      }
    }

    if (flushedChunks.length === 0) return Buffer.alloc(0)
    if (flushedChunks.length === 1) return flushedChunks[0] as Buffer
    return Buffer.concat(flushedChunks, totalLength)
  }

  getRate(): number {
    if (this.bypass) return 1.0
    const timescale = this.filterInstances.timescale as
      | { getRate?: () => number }
      | undefined
    return timescale?.getRate?.() ?? 1.0
  }

  resetState(): void {
    for (const name in this.filterInstances) {
      const instance = this.filterInstances[name]
      if (instance?.flush) {
        instance.flush()
      }

      if (name in FILTER_CLASSES) {
        delete this.filterInstances[name]
      }
    }
    this.activeFilters = []
  }

  get inputBytes(): number {
    return this.consumedBytes
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback
  ): void {
    this.consumedBytes += chunk.length
    if (this.bypass) {
      this.push(chunk)
      callback()
      return
    }
    this.push(this.process(chunk))
    callback()
  }

  override _flush(callback: TransformCallback): void {
    const remaining = this.flush()
    if (remaining.length > 0) this.push(remaining)
    callback()
  }

  private _normalizeFilters(
    filters: FiltersState | FilterSettings
  ): FilterSettings {
    let normalized: FilterSettings = {}
    if (filters && typeof filters === 'object') {
      if ('filters' in filters) {
        normalized = (filters as FiltersState).filters ?? {}
      } else {
        normalized = filters as FilterSettings
      }
    }

    return normalized
  }

  override _destroy(
    _err: Error | null,
    cb: (error?: Error | null) => void
  ): void {
    for (const name in this.filterInstances) {
      const instance = this.filterInstances[name]
      instance?.destroy?.()
      delete this.filterInstances[name]
    }
    this.activeFilters = []
    cb(null)
  }
}
