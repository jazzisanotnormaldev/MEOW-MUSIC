import type { AudioProcessingMode } from '../../playback/processing/audioContract.ts'
import type { AdmissionConfig } from '../admission/admission.types.ts'
import type { DosProtectionConfig } from '../api/dosProtection.types.ts'
import type { RateLimitConfig } from '../api/rateLimit.types.ts'
import type { RoutePlannerIpBlockEntry } from '../api/routeplanner.types.ts'
import type { MusixmatchConfig } from '../lyrics/musixmatch.types.ts'
import type { SourceHealthConfig } from '../sources/sourceHealth.types.ts'

export type ServerEngine = 'default' | 'bun'

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | { [key: string]: JsonValue }
  | JsonValue[]

export interface LimitRule {
  count: number

  windowMs: number
}

export interface AudioTransition {
  duration: number

  curve: string

  type: 'volume' | 'tape' | 'scratch' | 'both'
}

export interface ProxyEndpoint {
  url: string

  username?: string

  password?: string
}

export interface FeatureToggle {
  enabled: boolean
}

export interface SourceConfigBase {
  enabled: boolean

  network?: {
    proxy?: ProxyEndpoint
  }

  search?: {
    maxResults?: number
    defaultSource?: string | string[]
    unifiedSources?: string[]
    resolveExternalLinks?: boolean
    fetchChannelInfo?: boolean
  }

  playback?: {
    maxPlaylistLength?: number
    trackStuckThresholdMs?: number
    playerUpdateInterval?: number
    eventTimeoutMs?: number
    audio?: Record<string, unknown>
    sponsorblock?: Record<string, unknown>
  }

  [key: string]: unknown
}

export interface YouTubeSourceConfig {
  enabled: boolean

  allowItag: number[]

  targetItag: number | null

  getOAuthToken: boolean | 'TV' | 'AndroidVR_OAUTH'

  hl: string

  gl: string

  proxies: ProxyEndpoint[]

  fallbackSources: string[]

  clients: {
    search: string[]

    playback: string[]

    resolve: string[]

    settings: {
      TV: {
        refreshToken: string[]
      }

      AndroidVR_OAUTH?: {
        refreshToken: string[]
      }
    }
  }

  cipher: {
    url: string

    token: string | null
  }

  visitorData?: string

  [key: string]: unknown

  mirrorOfficialAlbums?: boolean
}

export interface SpotifySourceConfig {
  enabled: boolean

  clientId: string

  clientSecret: string

  externalAuthUrl: string

  market: string

  playlistLoadLimit: number

  playlistPageLoadConcurrency: number

  albumLoadLimit: number

  albumPageLoadConcurrency: number

  allowExplicit: boolean

  allowLocalFiles: boolean

  sp_dc: string

  extractColors?: boolean
}

export interface AppleMusicSourceConfig {
  enabled: boolean

  mediaApiToken: string

  market: string

  playlistLoadLimit: number

  albumLoadLimit: number

  playlistPageLoadConcurrency: number

  albumPageLoadConcurrency: number

  allowExplicit: boolean
}

export interface VKMusicSourceConfig extends SourceConfigBase {
  enabled: boolean

  userToken: string

  userCookie: string

  proxy: ProxyEndpoint

  network: {
    proxy: ProxyEndpoint
  }
}

export interface DeezerSourceConfig {
  enabled: boolean

  arl: string

  decryptionKey: string
}

export interface TidalSourceConfig {
  enabled: boolean

  token: string

  countryCode: string

  playlistLoadLimit: number

  playlistPageLoadConcurrency: number

  hifiApis: string[]

  hifiQualities: string[]
}

export interface JioSaavnSourceConfig extends SourceConfigBase {
  enabled: boolean

  playlistLoadLimit: number

  artistLoadLimit: number

  proxy: ProxyEndpoint

  network: {
    proxy: ProxyEndpoint
  }

  secretKey: string
}

export interface GaanaSourceConfig extends SourceConfigBase {
  enabled: boolean

  streamQuality: string

  playlistLoadLimit: number

  albumLoadLimit: number

  artistLoadLimit: number

  proxy: ProxyEndpoint

  network: {
    proxy: ProxyEndpoint
  }
}

export interface YandexMusicSourceConfig extends SourceConfigBase {
  enabled: boolean

  accessToken: string

  allowUnavailable: boolean

  allowExplicit: boolean

  artistLoadLimit: number

  albumLoadLimit: number

  playlistLoadLimit: number

  proxy: ProxyEndpoint

  network: {
    proxy: ProxyEndpoint
  }
}

export interface EternalBoxSourceConfig {
  enabled: boolean

  baseUrl: string

  searchResults: number

  enrichSpotify: boolean

  includeAnalysis: boolean

  includeAnalysisSummary: boolean

  eternalStream: boolean

  cacheMaxBytes: number

  maxBranches: number

  maxBranchThreshold: number

  branchThresholdStart: number

  branchThresholdStep: number

  branchTargetDivisor: number

  addLastEdge: boolean

  justBackwards: boolean

  justLongBranches: boolean

  removeSequentialBranches: boolean

  useFilteredSegments: boolean

  minRandomBranchChance: number

  maxRandomBranchChance: number

  randomBranchChanceDelta: number

  timbreWeight: number

  pitchWeight: number

  loudStartWeight: number

  loudMaxWeight: number

  durationWeight: number

  confidenceWeight: number

  infiniteStream: boolean

  maxReconnects: number

  reconnectDelayMs: number
}

export type EternalboxSourceConfig = EternalBoxSourceConfig

export interface AmazonMusicSourceConfig extends SourceConfigBase {
  enabled: boolean
  playlistLoadLimit: number
  albumLoadLimit: number
}

export interface BilibiliSourceConfig extends SourceConfigBase {
  enabled: boolean
  sessdata: string
  network: {
    proxy: ProxyEndpoint
  }
}

export interface GoogleDriveSourceConfig extends SourceConfigBase {
  enabled: boolean
  cookies: string
}

export interface SonglinkSourceConfig {
  enabled: boolean

  apiKey: string

  userCountry: string

  songIfSingle: boolean

  useApi: boolean

  useScrapeFallback: boolean

  preferredPlatforms: string[]

  fallbackToAny: boolean
}

export interface HttpSourceConfig {
  enabled: boolean

  userAgent: string
}

export interface FlowerySourceConfig {
  enabled: boolean

  voice: string

  translate: boolean

  silence: number

  speed: number

  enforceConfig: boolean
}

export interface LazyPySourceConfig {
  enabled: boolean

  service: string

  voice: string

  maxTextLength: number

  enforceConfig: boolean
}

export interface PiperSourceConfig {
  enabled: boolean

  url: string

  voice: string

  speaker: number

  speaker_id?: string | number

  length_scale: number

  noise_scale: number

  noise_w_scale: number
}

export interface AudiusSourceConfig {
  enabled: boolean

  appName: string

  apiKey: string

  apiSecret: string

  playlistLoadLimit: number

  albumLoadLimit: number
}

export interface QobuzSourceConfig {
  enabled: boolean

  userToken: string

  formatId: string

  allowExplicit: boolean
}

export interface MonochromeSourceConfig extends SourceConfigBase {
  instances: string[]

  streamingInstances: string[]

  qobuzInstances?: string[]

  quality: 'HI_RES_LOSSLESS' | 'LOSSLESS' | 'HIGH' | 'LOW' | string
}

export interface VoiceReceiveConfig {
  enabled: boolean

  format: 'pcm' | 'opus'
}

export interface DeezerSourceConfig {
  enabled: boolean

  arl: string

  decryptionKey: string
}

export interface PandoraSourceConfig {
  enabled: boolean

  csrfToken: string

  remoteTokenUrl: string
}

export interface SourcesRegistry {
  youtube: YouTubeSourceConfig

  spotify: SpotifySourceConfig

  applemusic: AppleMusicSourceConfig

  vkmusic: VKMusicSourceConfig

  deezer: DeezerSourceConfig

  tidal: TidalSourceConfig

  jiosaavn: JioSaavnSourceConfig

  gaana: GaanaSourceConfig

  yandexmusic: YandexMusicSourceConfig

  eternalbox: EternalBoxSourceConfig

  songlink: SonglinkSourceConfig

  http: HttpSourceConfig

  flowery: FlowerySourceConfig

  lazypytts: LazyPySourceConfig

  pipertts: PiperSourceConfig

  audius: AudiusSourceConfig

  qobuz: QobuzSourceConfig

  monochrome: MonochromeSourceConfig

  pandora: PandoraSourceConfig

  amazonmusic: AmazonMusicSourceConfig

  bluesky: FeatureToggle & {
    maxSearchResults?: number
  }

  anghami: FeatureToggle & {
    cookies: string
  }

  rss: FeatureToggle

  mixcloud: FeatureToggle

  audiomack: FeatureToggle

  bandcamp: FeatureToggle

  newgrounds: FeatureToggle

  soundcloud: FeatureToggle & {
    clientId: string
  }

  local: FeatureToggle & {
    basePath: string
  }

  vimeo: FeatureToggle

  iheartradio: FeatureToggle

  telegram: FeatureToggle

  shazam: FeatureToggle & {
    allowExplicit: boolean
  }

  bilibili: BilibiliSourceConfig

  genius: FeatureToggle

  pinterest: FeatureToggle

  'google-tts': FeatureToggle & {
    language: string
  }

  instagram: FeatureToggle

  kwai: FeatureToggle

  twitch: FeatureToggle

  chzzk: FeatureToggle

  zingmp3: FeatureToggle & {
    vietnamIp?: string
  }

  qqmusic: FeatureToggle & {
    cookie?: string
    uin?: string | number
    qmKeyst?: string
  }

  nicovideo: FeatureToggle

  reddit: FeatureToggle

  tumblr: FeatureToggle

  twitter: FeatureToggle

  lastfm: FeatureToggle & {
    apiKey: string
  }

  netease: FeatureToggle

  letrasmus: FeatureToggle

  googledrive: GoogleDriveSourceConfig

  tiktok: FeatureToggle

  [key: string]: FeatureToggle | SourceConfigBase | undefined
}

export interface ServerSection {
  host: string

  port: number

  password?: string

  useBunServer: boolean

  cors: boolean

  maxBodySize?: number

  bodyTimeout?: number

  headersTimeout?: number

  keepAliveTimeout?: number

  autoUpdate?: AutoUpdateSection
}

export interface AutoUpdateSection {
  enabled?: boolean

  channel?: 'dev' | 'stable'

  checkOnBoot?: boolean

  checkInterval?: number

  autoRestart?: boolean

  forceRestart?: boolean

  drainTimeout?: number
}

export interface SecuritySection {
  password?: string

  trustProxy: boolean

  dosProtection: DosProtectionConfig

  rateLimit: RateLimitConfig

  admission?: AdmissionConfig

  [key: string]: unknown
}

export const StreamOutputMode = {
  RAW: 'raw',
  DEMUXED: 'demuxed',
  PCM: 'pcm'
} as const
export type StreamOutputMode =
  (typeof StreamOutputMode)[keyof typeof StreamOutputMode]

export const StreamTransportPreset = {
  OFF: 'off',
  ENCRYPTED_ONLY: 'encrypted-only',
  BALANCED: 'balanced',
  FULL_OFFLOAD: 'full-offload',
  CPU_SAVER: 'cpu-saver',
  CUSTOM: 'custom'
} as const
export type StreamTransportPreset =
  (typeof StreamTransportPreset)[keyof typeof StreamTransportPreset]

export const StreamBufferProfileName = {
  COMPACT: 'compact',
  STANDARD: 'standard',
  LARGE: 'large'
} as const
export type StreamBufferProfileName =
  (typeof StreamBufferProfileName)[keyof typeof StreamBufferProfileName]

export interface StreamTransportBufferProfile {
  lowWatermarkBytes: number
  targetWatermarkBytes: number
  highWatermarkBytes: number
}

export interface StreamTransportAction {
  transport: 'worker' | 'direct'
  output: StreamOutputMode
  bufferProfile?: StreamBufferProfileName
}

export interface StreamTransportRuleMatch {
  sources?: string[]
  isLive?: boolean
  encrypted?: boolean
  protocols?: string[]
  formats?: string[]
  codecs?: string[]
  minDurationMs?: number
  maxDurationMs?: number
}

export interface StreamTransportRule {
  name?: string
  enabled?: boolean
  match: StreamTransportRuleMatch
  action: StreamTransportAction
}

export interface StreamTransportConfig {
  enabled: boolean
  preset: StreamTransportPreset
  sources: string[]
  excludeSources?: string[]
  defaultAction?: StreamTransportAction
  rules?: StreamTransportRule[]
  bufferProfiles?: Partial<
    Record<StreamBufferProfileName, StreamTransportBufferProfile>
  >
  limits?: {
    maxGlobalReserveBytes?: number
    maxConcurrentTransports?: number
  }
  fallback?: {
    onWorkerUnavailable?: 'direct' | 'error'
    handshakeTimeoutMs?: number
  }
}

export interface ClusterSection {
  enabled: boolean

  workers: number

  minWorkers: number

  runtime: {
    workerMaxOldSpaceMb: number
    workerExposeGc: boolean
    workerExecArgv: string[]
    sourceWorkerMaxOldSpaceMb: number
    sourceWorkerExposeGc: boolean
    sourceWorkerExecArgv: string[]
  }

  specializedSourceWorker: {
    enabled: boolean
    count: number
    maxConcurrentTasks?: number
    maxConcurrentStreams?: number
    maxQueuedTasks?: number
    eventLoopResolutionMs?: number
    lifecycle?: import('../sources/source.types.ts').SourceLifecycleConfig
    microWorkers?: number
    tasksPerWorker?: number
    silentLogs: boolean
  }

  streamTransport?: StreamTransportConfig

  commandTimeout: number

  fastCommandTimeout: number

  timeouts?: {
    heavyMs: number
    fastMs: number
  }

  maxRetries: number

  hibernation: {
    enabled: boolean
    timeoutMs: number
  }

  scaling: {
    maxPlayersPerWorker: number
    targetUtilization: number
    scaleUpThreshold: number
    scaleDownThreshold: number
    checkIntervalMs: number
    idleWorkerTimeoutMs: number
    queueLengthScaleUpFactor: number
    lagPenaltyLimit: number
    cpuPenaltyLimit: number
  }

  endpoint: {
    patchEnabled: boolean
    allowExternalPatch: boolean
    code: string
  }
}

export interface LoggingSection {
  level: string

  redaction?: {
    enabled?: boolean
    mode?: 'mask' | 'trace' | 'off'
    ips?: boolean
    tokens?: boolean
    passwords?: boolean
    userPaths?: boolean
    networkInfo?: boolean
    cookies?: boolean
    emails?: boolean
    discordIds?: boolean
    accountInfo?: boolean
  }

  file: {
    enabled: boolean
    path: string
    rotation: string
    ttlDays: number
    redactSensitive?: boolean
  }

  debug: {
    all: boolean
    request: boolean
    session: boolean
    player: boolean
    filters: boolean
    sources: boolean
    lyrics: boolean
    youtube: boolean
    'youtube-cipher': boolean
    sabr: boolean
    potoken: boolean
  }
}

export interface NetworkSection {
  [key: string]: unknown
  proxy: {
    enabled: boolean
    strategy: string
    retries: number
    timeout: number
    shuffleOnStart: boolean
    list: ProxyEndpoint[]
  }

  connection: {
    logAllChecks: boolean
    interval: number
    timeout: number
    thresholds: {
      bad: number
      average: number
    }
  }

  routePlanner: {
    strategy: string
    bannedIpCooldown: number
    ipBlocks: RoutePlannerIpBlockEntry[]
  }
}

export interface FilterConfig {
  enabled: {
    tremolo: boolean
    vibrato: boolean
    lowpass: boolean
    highpass: boolean
    rotation: boolean
    karaoke: boolean
    distortion: boolean
    channelMix: boolean
    equalizer: boolean
    chorus: boolean
    compressor: boolean
    echo: boolean
    phaser: boolean
    timescale: boolean
  }
}

export interface NodelinkConfig {
  [key: string]: unknown
  server: ServerSection
  cluster: ClusterSection
  logging: LoggingSection
  connection: NetworkSection['connection']
  rateLimit: SecuritySection['rateLimit']
  dosProtection: SecuritySection['dosProtection']
  admission?: AdmissionConfig
  sourceHealth?: SourceHealthConfig
  trustProxy: boolean
  network: NetworkSection
  search: {
    maxResults: number
    defaultSource: string | string[]
    unifiedSources: string[]
    resolveExternalLinks: boolean
    fetchChannelInfo: boolean
  }
  playback: {
    disablePlayers?: boolean
    maxPlaylistLength: number
    playerUpdateInterval: number
    statsUpdateInterval: number
    trackStuckThresholdMs: number
    eventTimeoutMs: number
    zombieThresholdMs: number
    sponsorblock: {
      enabled: boolean
      api: string
      categories: string[]
      actionTypes: string[]
      skipMarginMs: number
    }
    filters: FilterConfig
    audio: {
      processingMode?: AudioProcessingMode
      visualization?: boolean
      quality: string
      encryption: string
      resamplingQuality: string
      opusComplexity?: number
      loudnessNormalizer: boolean
      lookaheadMs: number
      gateThresholdLUFS: number
      fading: {
        enabled: boolean
        trackStart: AudioTransition
        trackEnd: AudioTransition
        trackStop: AudioTransition
        seek: AudioTransition
        pause: AudioTransition
        resume: AudioTransition
        ducking: {
          enabled: boolean
          duration: number
          targetVolume: number
          curve: string
        }
      }
      crossfade: {
        enabled: boolean
        duration: number
        curve: string
        mode: 'preload' | 'stream' | 'smart'
        minBufferMs: number
        bufferMs: number
      }
    }
    voiceReceive: VoiceReceiveConfig
    mix: {
      enabled: boolean
      defaultVolume: number
      maxLayersMix: number
      autoCleanup: boolean
    }
  }
  api: {
    enableTrackStreamEndpoint: boolean
    enableLoadStreamEndpoint: boolean
    enableHlsEndpoint: boolean
    metrics: {
      enabled: boolean
      authorization: {
        type: 'Bearer' | 'Basic'
        username: string
        password: string
      }
    }
  }
  experimental: {
    enableHoloTracks: boolean
  }

  sources: SourcesRegistry

  lyrics: {
    fallbackSource: string
    preferredSources?: string[]
    musixmatch?: MusixmatchConfig
    unison?: FeatureToggle & {
      proxy?:
        | import('../utils.types.ts').HttpProxyConfig
        | string
        | Array<import('../utils.types.ts').HttpProxyConfig | string>
    }
    lrcRed?: FeatureToggle & {
      proxy?:
        | import('../utils.types.ts').HttpProxyConfig
        | string
        | Array<import('../utils.types.ts').HttpProxyConfig | string>
    }
    lrclib?: FeatureToggle & {
      enableWordSync?: boolean
      proxy?:
        | import('../utils.types.ts').HttpProxyConfig
        | string
        | Array<import('../utils.types.ts').HttpProxyConfig | string>
    }
    [source: string]: unknown
  }

  meanings: {
    [key: string]: FeatureToggle | undefined
  }

  metrics: {
    enabled: boolean
    authorization: {
      type: 'Bearer' | 'Basic' | string
      username: string
      password: string
    }
  }

  plugins: Array<{
    name: string
    source: string
    path?: string
  }>

  cache?: {
    diskEnabled?: boolean
  }

  pluginConfig: Record<string, Record<string, unknown>>
}
