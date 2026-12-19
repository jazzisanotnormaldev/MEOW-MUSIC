import type {
  FilterInstance,
  FilterSettings
} from '../../typings/playback/filters.types.ts'

export abstract class BaseFilter implements FilterInstance {
  public audioCapabilities?: FilterInstance['audioCapabilities']
  public abstract priority: number

  public abstract process(chunk: Buffer): Buffer

  public abstract update(settings: FilterSettings): void

  public abstract flush(): Buffer
}
