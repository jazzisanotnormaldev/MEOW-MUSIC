import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type {
  SourceInstance,
  SourceResult,
  TrackInfo,
  TrackStreamResult,
  TrackUrlResult,
  WorkerNodeLink
} from '../typings/sources/source.types.ts'
import type { SourceTestCase } from '../typings/sources/test.types.ts'
import type { TrackEncodeInput } from '../typings/utils.types.ts'
import { encodeTrack, logger } from '../utils.ts'

const EXTENSION_TYPE_MAP = Object.freeze({
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'm4a',
  mp4: 'mp4',
  mov: 'mov',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  webm: 'webm',
  weba: 'weba',
  flv: 'flv'
} satisfies Record<string, string>)

interface LocalSourceConfig {
  enabled?: boolean

  basePath?: string
}

interface LocalTrackMetadata {
  [x: string]: unknown
  fileType: string

  streamType: string

  bitrateKbps: number | 'unknown'

  durationMs: number
}

interface Mp3HeaderInfo {
  [x: string]: unknown
  bitrateKbps: number | null
}

interface LocalTrackInfo extends TrackEncodeInput {
  [x: string]: unknown
  isSeekable: boolean

  uri: string

  artworkUrl: null

  isrc: null
}

interface LocalTrackData {
  encoded: string

  info: LocalTrackInfo

  pluginInfo: LocalTrackMetadata
}

interface LocalResolvedTrack extends TrackInfo {
  pluginInfo?: LocalTrackMetadata
}

interface LocalAdditionalData {
  startTime?: number
}

export default class LocalSource implements SourceInstance {
  public static readonly _TESTS: SourceTestCase[] = [
    {
      id: 'local.traversal.blocked',
      name: 'Local path traversal blocked',
      input: {
        type: 'resolve',
        value: '../package.json'
      },
      expect: {
        result: { type: 'error' }
      }
    },
    {
      id: 'local.file.missing',
      name: 'Local non-existent file returns empty',
      input: {
        type: 'resolve',
        value: 'non-existent-file.mp3'
      },
      expect: {
        result: { type: 'empty' }
      }
    }
  ]

  public readonly nodelink: WorkerNodeLink

  public readonly searchTerms: string[]

  public readonly priority: number

  public readonly config: LocalSourceConfig

  private cachedRealBasePath: string | null = null

  public constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.searchTerms = []
    this.priority = 20
    this.config = this.getConfig()
    this.streamCapabilities = {
      protocols: ['local'],
      formats: ['arbitrary']
    }
  }

  public readonly streamCapabilities: import('../typings/sources/source.types.ts').SourceStreamCapabilities

  private getConfig(): LocalSourceConfig {
    const sourceKey = 'local'
    const rawConfig = this.nodelink.options.sources?.[sourceKey] as
      | LocalSourceConfig
      | undefined

    return {
      enabled: rawConfig?.enabled === true,
      basePath:
        typeof rawConfig?.basePath === 'string' && rawConfig.basePath.length > 0
          ? rawConfig.basePath
          : './'
    }
  }

  private mapExtensionToType(extension: string): string {
    const extensionMap: Record<string, string> = EXTENSION_TYPE_MAP
    return extensionMap[extension] || 'arbitrary'
  }

  private readMagicBytes(filePath: string, size = 4096): Buffer {
    const fileDescriptor = fs.openSync(filePath, 'r')
    try {
      const header = Buffer.alloc(size)
      const bytesRead = fs.readSync(fileDescriptor, header, 0, size, 0)
      return header.subarray(0, bytesRead)
    } finally {
      fs.closeSync(fileDescriptor)
    }
  }

  private detectTypeByMagic(header: Buffer): string | null {
    if (header.length < 4) {
      return null
    }

    const firstByte = header[0] ?? 0
    const secondByte = header[1] ?? 0
    const thirdByte = header[2] ?? 0
    const fourthByte = header[3] ?? 0

    if (header.subarray(0, 4).toString('ascii') === 'fLaC') {
      return 'audio/flac'
    }

    if (header.subarray(0, 4).toString('ascii') === 'OggS') {
      return header.includes(Buffer.from('OpusHead'))
        ? 'audio/opus'
        : 'audio/ogg'
    }

    if (
      header.length >= 12 &&
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'WAVE'
    ) {
      return 'audio/wav'
    }

    if (header.subarray(0, 3).toString('ascii') === 'ID3') {
      return 'audio/mpeg'
    }

    if (
      (firstByte === 0xff && (secondByte & 0xe0) === 0xe0) ||
      this.parseMp3Header(header)
    ) {
      return 'audio/mpeg'
    }

    if (firstByte === 0xff && (secondByte & 0xf6) === 0xf0) {
      return 'audio/aac'
    }

    if (
      header.length >= 8 &&
      header.subarray(4, 8).toString('ascii') === 'ftyp'
    ) {
      return 'm4a'
    }

    if (
      firstByte === 0x1a &&
      secondByte === 0x45 &&
      thirdByte === 0xdf &&
      fourthByte === 0xa3
    ) {
      return 'webm'
    }

    if (header.subarray(0, 3).toString('ascii') === 'FLV') {
      return 'flv'
    }

    return null
  }

  private detectLocalAudioType(filePath: string, extension = ''): string {
    try {
      const stat = fs.statSync(filePath, { throwIfNoEntry: false })
      if (!stat?.isFile()) {
        return this.mapExtensionToType(extension)
      }
      const header = this.readMagicBytes(filePath)
      const detectedType = this.detectTypeByMagic(header)
      if (detectedType) {
        return detectedType
      }
    } catch (error) {
      logger(
        'warn',
        'Sources',
        `Could not read magic bytes for "${filePath}": ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    return this.mapExtensionToType(extension)
  }

  private parseMp3Header(buffer: Buffer): Mp3HeaderInfo | null {
    const b1 = buffer[0]
    const b2 = buffer[1]
    const b3 = buffer[2]

    if (
      b1 !== 0xff ||
      b2 === undefined ||
      b3 === undefined ||
      (b2 & 0xe0) !== 0xe0
    ) {
      return null
    }

    const versionBits = (b2 & 0x18) >> 3
    const bitrateIndex = (b3 & 0xf0) >> 4
    if (bitrateIndex < 1 || bitrateIndex > 14) {
      return null
    }

    const versions = ['2.5', 'x', '2', '1'] as const
    const version = versions[versionBits] || 'unknown'
    const bitrateTable: Record<string, Array<number | null>> = {
      '1': [
        null,
        32,
        40,
        48,
        56,
        64,
        80,
        96,
        112,
        128,
        160,
        192,
        224,
        256,
        320
      ],
      '2': [null, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
      '2.5': [null, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    }

    return {
      bitrateKbps: bitrateTable[version]?.[bitrateIndex] ?? null
    }
  }

  private detectId3v2Size(fileDescriptor: number): number {
    const header = Buffer.alloc(10)
    fs.readSync(fileDescriptor, header, 0, 10, 0)

    if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
      const size =
        (((header[6] ?? 0) & 0x7f) << 21) |
        (((header[7] ?? 0) & 0x7f) << 14) |
        (((header[8] ?? 0) & 0x7f) << 7) |
        ((header[9] ?? 0) & 0x7f)

      return size + 10
    }

    return 0
  }

  private readFileInfo(filePath: string): LocalTrackMetadata {
    const extension = path.extname(filePath).slice(1).toLowerCase()
    const stats = fs.statSync(filePath)
    const info: LocalTrackMetadata = {
      fileType: extension,
      streamType: this.detectLocalAudioType(filePath, extension),
      bitrateKbps: 'unknown',
      durationMs: -1
    }

    if (extension === 'mp3') {
      const fileDescriptor = fs.openSync(filePath, 'r')
      const skipBytes = this.detectId3v2Size(fileDescriptor)
      const buffer = Buffer.alloc(4096)

      fs.readSync(fileDescriptor, buffer, 0, buffer.length, skipBytes)
      fs.closeSync(fileDescriptor)

      const header = this.parseMp3Header(buffer)
      info.bitrateKbps = header?.bitrateKbps ?? 'unknown'

      const bitsPerSecond =
        (typeof info.bitrateKbps === 'number' ? info.bitrateKbps : 128) * 1000
      info.durationMs = bitsPerSecond
        ? Math.floor(((stats.size * 8) / bitsPerSecond) * 1000)
        : 0
    }

    return info
  }

  private isPathInsideBase(basePath: string, filePath: string): boolean {
    const relativePath = path.relative(basePath, filePath)
    return (
      relativePath !== '' &&
      relativePath !== '..' &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath)
    )
  }

  private async resolveValidPath(targetPath: string): Promise<{
    filePath: string
    isTraversal: boolean
  }> {
    try {
      const basePath = path.resolve(this.config.basePath ?? './')
      const absolutePath = path.isAbsolute(targetPath)
        ? path.resolve(targetPath)
        : path.resolve(basePath, targetPath)

      if (!this.isPathInsideBase(basePath, absolutePath)) {
        return { filePath: absolutePath, isTraversal: true }
      }

      let realBasePath = this.cachedRealBasePath
      if (!realBasePath) {
        try {
          realBasePath = await fs.promises.realpath(basePath)
          this.cachedRealBasePath = realBasePath
        } catch {
          return { filePath: absolutePath, isTraversal: false }
        }
      }

      let realFilePath: string
      try {
        realFilePath = await fs.promises.realpath(absolutePath)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return { filePath: absolutePath, isTraversal: false }
        }
        return { filePath: absolutePath, isTraversal: true }
      }

      if (!this.isPathInsideBase(realBasePath, realFilePath)) {
        return { filePath: realFilePath, isTraversal: true }
      }

      return { filePath: realFilePath, isTraversal: false }
    } catch {
      return { filePath: '', isTraversal: true }
    }
  }

  private buildTrack(
    filePath: string,
    metadata: LocalTrackMetadata
  ): LocalTrackData {
    const info: LocalTrackInfo = {
      identifier: filePath,
      isSeekable: metadata.durationMs > 0,
      author: 'unknown',
      length: metadata.durationMs,
      isStream: false,
      position: 0,
      title: path.basename(filePath),
      uri: filePath,
      artworkUrl: null,
      isrc: null,
      sourceName: 'local',
      details: []
    }

    return {
      encoded: encodeTrack(info),
      info,
      pluginInfo: metadata
    }
  }

  private getTrackMetadata(
    track: LocalResolvedTrack
  ): LocalTrackMetadata | null {
    return track.pluginInfo ?? null
  }

  public async setup(): Promise<boolean> {
    return true
  }

  public async search(query: string): Promise<SourceResult> {
    const { filePath, isTraversal } = await this.resolveValidPath(query)

    logger('debug', 'Sources', `Searching local file: ${filePath}`)

    if (isTraversal) {
      logger(
        'warn',
        'Sources',
        `Path traversal attempt blocked for local source: "${query}"`
      )
      return {
        loadType: 'error',
        exception: {
          message: 'Path traversal is not allowed.',
          severity: 'common'
        }
      }
    }

    try {
      const stats = await fs.promises.stat(filePath)
      if (!stats.isFile()) {
        logger(
          'warn',
          'Sources',
          `Local path is not a regular file: ${filePath}`
        )
        return { loadType: 'empty', data: {} }
      }

      await fs.promises.access(filePath, fs.constants.R_OK)

      const metadata = this.readFileInfo(filePath)
      const track = this.buildTrack(filePath, metadata)

      logger(
        'debug',
        'Sources',
        `Local track found: ${track.info.title} [${metadata.fileType}]`
      )

      return { loadType: 'track', data: track }
    } catch (error) {
      logger(
        'warn',
        'Sources',
        `Local file not found or unreadable: ${filePath} - ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      return { loadType: 'empty', data: {} }
    }
  }

  public async resolve(filePath: string): Promise<SourceResult> {
    return this.search(filePath)
  }

  public async getTrackUrl(track: LocalResolvedTrack): Promise<TrackUrlResult> {
    const { filePath, isTraversal } = await this.resolveValidPath(
      track.uri || ''
    )
    if (isTraversal) {
      logger(
        'warn',
        'Sources',
        `Path traversal attempt blocked in getTrackUrl: "${track.uri}"`
      )
      return {
        url: '',
        protocol: 'local',
        format: 'arbitrary',
        exception: {
          message: 'Path traversal is not allowed.',
          severity: 'common'
        }
      }
    }

    const extension = path.extname(filePath).slice(1).toLowerCase()
    const metadata = this.getTrackMetadata(track)
    const streamType =
      metadata?.streamType ?? this.detectLocalAudioType(filePath, extension)

    return {
      url: filePath,
      protocol: 'local',
      format: streamType
    }
  }

  public async loadStream(
    decodedTrack: LocalResolvedTrack,
    _url: string,
    _protocol?: string,
    additionalData?: LocalAdditionalData
  ): Promise<TrackStreamResult> {
    const { filePath, isTraversal } = await this.resolveValidPath(
      decodedTrack.uri || ''
    )
    if (isTraversal) {
      logger(
        'warn',
        'Sources',
        `Path traversal attempt blocked in loadStream: "${decodedTrack.uri}"`
      )
      throw new Error('Path traversal is not allowed.')
    }

    const stats = await fs.promises.stat(filePath).catch(() => null)
    if (!stats?.isFile()) {
      throw new Error('Local file not found or is not a regular file.')
    }

    const extension = path.extname(filePath).slice(1).toLowerCase()
    const metadata = this.getTrackMetadata(decodedTrack)
    const streamType =
      metadata?.streamType ?? this.detectLocalAudioType(filePath, extension)

    const startTime = additionalData?.startTime ?? 0
    const seeking = startTime > 0 && decodedTrack.isSeekable
    let offset = 0
    if (seeking) {
      const info = this.readFileInfo(filePath)
      const bitsPerSecond =
        (typeof info.bitrateKbps === 'number' ? info.bitrateKbps : 128) * 1000
      if (info.durationMs > 0) {
        offset = Math.floor((bitsPerSecond * startTime) / 8000)
      }
    }

    let stream: Readable
    if (typeof Bun !== 'undefined' && Number.isSafeInteger(offset)) {
      const file = Bun.file(filePath)
      stream = Readable.fromWeb((offset ? file.slice(offset) : file).stream())
    } else {
      stream = fs.createReadStream(filePath, { start: offset })
    }

    stream.once('close', () => stream.emit('finishBuffering'))
    if (!seeking) {
      stream.on('error', (error) => {
        logger('error', 'Sources', `Local stream error: ${error.message}`)
      })
    }

    return { stream, type: streamType }
  }
}
