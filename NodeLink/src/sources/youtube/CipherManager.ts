import type {
  SourceInstance,
  WorkerNodeLink
} from '../../typings/sources/source.types.ts'
import type {
  ICachedPlayerScript,
  ICipherManager,
  ProxySnapshot,
  YouTubeContext
} from '../../typings/sources/youtube.types.ts'
import type {
  YouTubeCipherConfig,
  YouTubeCipherServiceResponse,
  YouTubeSourceProxyRuntime
} from '../../typings/sources/youtubeClient.types.ts'
import type { HttpRequestHeaders } from '../../typings/utils.types.ts'
import {
  getVersion,
  http1makeRequest,
  logger,
  makeRequest
} from '../../utils.ts'

const CACHE_DURATION_MS = 12 * 60 * 60 * 1000
const VERSION = getVersion()

function isYouTubeSourceProxyRuntime(
  value: SourceInstance | null | undefined
): value is SourceInstance & YouTubeSourceProxyRuntime {
  if (!value) {
    return false
  }
  const maybeProxyRuntime = value as SourceInstance & YouTubeSourceProxyRuntime

  return !!maybeProxyRuntime.getProxy || !!maybeProxyRuntime.reportProxyStatus
}

class CachedPlayerScript implements ICachedPlayerScript {
  url: string
  expireTimestampMs: number

  constructor(url: string) {
    this.url = url.startsWith('http') ? url : `https://www.youtube.com${url}`
    this.expireTimestampMs = Date.now() + CACHE_DURATION_MS
  }
}

export default class CipherManager implements ICipherManager {
  nodelink: WorkerNodeLink
  config: YouTubeCipherConfig
  cachedPlayerScript: ICachedPlayerScript | null
  cipherLoadLock: boolean
  explicitPlayerScriptUrl: ICachedPlayerScript | null
  userAgent: string
  stsCache: Map<string, string>
  stsCacheInterval: ReturnType<typeof setInterval> | null

  constructor(nodelink: WorkerNodeLink) {
    this.nodelink = nodelink
    this.config = {
      ...((
        (
          nodelink.options.sources as unknown as
            | Record<string, unknown>
            | undefined
        )?.youtube as { cipher?: YouTubeCipherConfig } | undefined
      )?.cipher ?? {})
    }
    if (this.config.url) {
      this.config.url = this.config.url.replace(/\/+$/, '')
    }

    this.cachedPlayerScript = null
    this.cipherLoadLock = false
    this.explicitPlayerScriptUrl = null
    this.userAgent = `nodelink/${VERSION} (https://github.com/PerformanC/NodeLink)`
    this.stsCache = new Map()
    this.stsCacheInterval = setInterval(() => {
      this.stsCache.clear()
      logger('debug', 'YouTube-Cipher', 'Cleared STS cache (12h interval)')
    }, CACHE_DURATION_MS)
    this.stsCacheInterval.unref()
  }

  private getYouTubeSource(): YouTubeSourceProxyRuntime | null {
    const source = this.nodelink.sources?.getSource?.('youtube')
    return isYouTubeSourceProxyRuntime(source) ? source : null
  }

  private pickProxy(rotate = true): ProxySnapshot | undefined {
    return this.getYouTubeSource()?.getProxy?.(rotate)
  }

  private reportProxyStatus(
    proxy: ProxySnapshot | undefined,
    success: boolean,
    status: number,
    latency = 0
  ): void {
    this.getYouTubeSource()?.reportProxyStatus?.(
      proxy,
      success,
      status,
      latency
    )
  }

  cleanup(): void {
    if (this.stsCacheInterval) {
      clearInterval(this.stsCacheInterval)
      this.stsCacheInterval = null
    }
    this.stsCache.clear()
  }

  setPlayerScriptUrl(url: string): void {
    this.explicitPlayerScriptUrl = new CachedPlayerScript(url)
    logger(
      'debug',
      'YouTube-Cipher',
      `Explicit player script URL set: ${this.explicitPlayerScriptUrl.url}`
    )
  }

  async getPlayerScript(): Promise<ICachedPlayerScript | null> {
    if (this.cipherLoadLock) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return this.getCachedPlayerScript()
    }

    const cachedUrl = this.nodelink.credentialManager?.get(
      'yt_player_script_url'
    )
    if (
      typeof cachedUrl === 'string' &&
      cachedUrl &&
      !this.explicitPlayerScriptUrl
    ) {
      this.cachedPlayerScript = new CachedPlayerScript(cachedUrl)
      return this.cachedPlayerScript
    }

    this.cipherLoadLock = true
    try {
      if (
        this.explicitPlayerScriptUrl &&
        Date.now() < this.explicitPlayerScriptUrl.expireTimestampMs
      ) {
        logger(
          'debug',
          'YouTube-Cipher',
          `Using explicit player script URL: ${this.explicitPlayerScriptUrl.url}`
        )
        this.cachedPlayerScript = this.explicitPlayerScriptUrl
        return this.cachedPlayerScript
      }

      const scriptUrl = await this.fetchPlayerScriptFromWatchPage('dQw4w9WgXcQ')
      if (!scriptUrl) {
        logger(
          'warn',
          'YouTube-Cipher',
          'Failed to obtain player script URL. Cipher manager might not function correctly.'
        )
        return null
      }

      this.cachedPlayerScript = new CachedPlayerScript(scriptUrl)
      logger(
        'debug',
        'YouTube-Cipher',
        `Obtained player script from watch page: ${this.cachedPlayerScript.url}`
      )
      return this.cachedPlayerScript
    } finally {
      this.cipherLoadLock = false
    }
  }

  async getCachedPlayerScript(): Promise<ICachedPlayerScript | null> {
    if (
      this.explicitPlayerScriptUrl &&
      Date.now() < this.explicitPlayerScriptUrl.expireTimestampMs
    ) {
      return this.explicitPlayerScriptUrl
    }

    if (
      !this.cachedPlayerScript ||
      Date.now() >= this.cachedPlayerScript.expireTimestampMs
    ) {
      return this.getPlayerScript()
    }

    return this.cachedPlayerScript
  }

  async getTimestamp(playerUrl: string): Promise<string> {
    const cachedSts = this.stsCache.get(playerUrl)
    if (cachedSts) {
      return cachedSts
    }

    const persistedSts = this.nodelink.credentialManager?.get(
      `yt_sts_${playerUrl}`
    )
    if (typeof persistedSts === 'string' && persistedSts) {
      this.stsCache.set(playerUrl, persistedSts)
      return persistedSts
    }

    if (!this.config.url) {
      const proxy = this.pickProxy(true)
      const startTime = Date.now()
      let response: Awaited<ReturnType<typeof makeRequest>>
      try {
        response = await makeRequest(playerUrl, { method: 'GET', proxy })
      } catch (error) {
        this.reportProxyStatus(proxy, false, 500, Date.now() - startTime)
        throw error
      }

      const { body, error, statusCode } = response
      this.reportProxyStatus(
        proxy,
        !error && statusCode === 200,
        statusCode ?? 500,
        Date.now() - startTime
      )

      const scriptContent = typeof body === 'string' ? body : ''
      if (error || statusCode !== 200 || !scriptContent) {
        const reason = error || `Status ${statusCode ?? 'unknown'}`
        logger(
          'error',
          'YouTube-Cipher',
          `Failed to fetch player script for timestamp: ${reason}`
        )
        throw new Error(
          `Failed to fetch player script for timestamp: ${reason}`
        )
      }

      const timestampMatch = scriptContent.match(
        /(?:signatureTimestamp|sts):(\d+)/
      )
      const sts = timestampMatch?.[1]
      if (!sts) {
        logger(
          'error',
          'YouTube-Cipher',
          `Timestamp not found in player script: ${playerUrl}`
        )
        throw new Error(`Timestamp not found in player script: ${playerUrl}`)
      }

      logger(
        'debug',
        'YouTube-Cipher',
        `Extracted timestamp from player script: ${sts}`
      )
      this.stsCache.set(playerUrl, sts)
      this.nodelink.credentialManager?.set(
        `yt_sts_${playerUrl}`,
        sts,
        CACHE_DURATION_MS
      )
      return sts
    }

    const headers: HttpRequestHeaders = {
      'Content-Type': 'application/json',
      'User-Agent': this.userAgent
    }
    if (this.config.token) {
      headers.Authorization = this.config.token
    }

    logger('debug', 'YouTube-Cipher', `Fetching STS via /get_sts: ${playerUrl}`)

    const proxy = this.pickProxy(true)
    const startTime = Date.now()
    let response: Awaited<ReturnType<typeof makeRequest>>
    try {
      response = await makeRequest(`${this.config.url}/get_sts`, {
        method: 'POST',
        headers,
        body: { player_url: playerUrl },
        disableBodyCompression: true,
        proxy
      })
    } catch (error) {
      this.reportProxyStatus(proxy, false, 500, Date.now() - startTime)
      throw error
    }

    const { body, error, statusCode } = response
    this.reportProxyStatus(
      proxy,
      !error && statusCode === 200,
      statusCode ?? 500,
      Date.now() - startTime
    )

    const parsedBody = (body ?? {}) as YouTubeCipherServiceResponse
    if (error || statusCode !== 200 || !parsedBody.sts) {
      const detail =
        error ||
        parsedBody.message ||
        (typeof body === 'object' ? JSON.stringify(body) : body) ||
        'Invalid response'
      logger(
        'error',
        'YouTube-Cipher',
        `Failed to get STS from cipher service (Status: ${statusCode ?? 'unknown'}): ${detail}`
      )
      throw new Error(`Failed to get STS: ${detail}`)
    }

    logger('debug', 'YouTube-Cipher', `Received STS: ${parsedBody.sts}`)
    this.stsCache.set(playerUrl, parsedBody.sts)
    return parsedBody.sts
  }

  async checkCipherServerStatus(): Promise<boolean> {
    if (!this.config.url) {
      logger(
        'warn',
        'YouTube-Cipher',
        'Remote cipher URL is not configured. Skipping online check.'
      )
      return false
    }

    try {
      const headers: HttpRequestHeaders = {
        'User-Agent': this.userAgent
      }
      if (this.config.token) {
        headers.Authorization = this.config.token
      }

      const proxy = this.pickProxy(true)
      const startTime = Date.now()
      const { statusCode, error } = await http1makeRequest(
        `${this.config.url}/`,
        {
          method: 'GET',
          timeout: 5000,
          headers,
          proxy
        }
      )

      this.reportProxyStatus(
        proxy,
        !error && statusCode === 200,
        statusCode ?? 500,
        Date.now() - startTime
      )

      if (error || statusCode !== 200) {
        logger(
          'warn',
          'YouTube-Cipher',
          `Cipher server at ${this.config.url} is offline or unreachable. Status: ${statusCode || 'N/A'}`
        )
        return false
      }

      logger(
        'info',
        'YouTube-Cipher',
        `Cipher server at ${this.config.url} is online.`
      )
      return true
    } catch {
      this.reportProxyStatus(undefined, false, 500, 0)
      logger(
        'warn',
        'YouTube-Cipher',
        `Cipher server at ${this.config.url} is offline or unreachable.`
      )
      return false
    }
  }

  async resolveUrl(
    streamUrl: string,
    encryptedSignature: string | null,
    nParam: string | null,
    signatureKey: string | null,
    playerScript: ICachedPlayerScript,
    _context?: YouTubeContext
  ): Promise<string> {
    if (!this.config.url) {
      throw new Error('Remote cipher URL is not configured.')
    }

    const requestBody: Record<string, string> = {
      stream_url: streamUrl,
      player_url: playerScript.url
    }

    if (encryptedSignature) {
      requestBody.encrypted_signature = encryptedSignature
      requestBody.signature_key = signatureKey || 'sig'
    }

    if (nParam) {
      requestBody.n_param = nParam
    }

    const headers: HttpRequestHeaders = {
      'Content-Type': 'application/json',
      'User-Agent': this.userAgent
    }
    if (this.config.token) {
      headers.Authorization = this.config.token
    }

    logger(
      'debug',
      'YouTube-Cipher',
      `Resolving URL via /resolve_url: ${streamUrl}`
    )
    logger(
      'debug',
      'YouTube-Cipher',
      `Sending to cipher service for player ${playerScript.url}`
    )

    const proxy = this.pickProxy(true)
    const startTime = Date.now()
    let response: Awaited<ReturnType<typeof makeRequest>>
    try {
      response = await makeRequest(`${this.config.url}/resolve_url`, {
        method: 'POST',
        headers,
        body: requestBody,
        disableBodyCompression: true,
        proxy
      })
    } catch (error) {
      this.reportProxyStatus(proxy, false, 500, Date.now() - startTime)
      throw error
    }

    const { body, error, statusCode } = response
    this.reportProxyStatus(
      proxy,
      !error && statusCode === 200,
      statusCode ?? 500,
      Date.now() - startTime
    )

    const parsedBody = (body ?? {}) as YouTubeCipherServiceResponse
    if (error || statusCode !== 200 || !parsedBody.resolved_url) {
      const detail =
        error ||
        parsedBody.message ||
        (typeof body === 'object' ? JSON.stringify(body) : body) ||
        'Invalid response'
      logger(
        'error',
        'YouTube-Cipher',
        `Failed to resolve URL via cipher service (Status: ${statusCode ?? 'unknown'}): ${detail}`
      )
      throw new Error(`Failed to resolve URL: ${detail}`)
    }

    logger(
      'debug',
      'YouTube-Cipher',
      `Received from cipher service (Status: ${statusCode}): ${parsedBody.resolved_url}`
    )

    logger(
      'debug',
      'YouTube-Cipher',
      `Resolved URL: ${parsedBody.resolved_url}`
    )
    return parsedBody.resolved_url
  }

  private async fetchPlayerScriptFromWatchPage(
    videoId: string
  ): Promise<string | null> {
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`
    const proxy = this.pickProxy(true)
    const startTime = Date.now()
    let response: Awaited<ReturnType<typeof makeRequest>>
    try {
      response = await makeRequest(watchUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36'
        },
        proxy
      })
    } catch (error) {
      this.reportProxyStatus(proxy, false, 500, Date.now() - startTime)
      throw error
    }

    const { body, error, statusCode } = response
    this.reportProxyStatus(
      proxy,
      !error && statusCode === 200,
      statusCode ?? 500,
      Date.now() - startTime
    )

    const watchPage = typeof body === 'string' ? body : ''
    if (statusCode === 429) {
      logger(
        'warn',
        'YouTube-Cipher',
        'Watch page returned 429, attempting fallback endpoints for player script...'
      )
      const fallback = await this._fetchFallbackPlayerScriptUrl(videoId)
      if (fallback) return fallback
    }
    if (error || statusCode !== 200 || !watchPage) {
      const reason = error || `Status ${statusCode ?? 'unknown'}`
      throw new Error(`Failed to fetch watch page for player script: ${reason}`)
    }

    const jsUrlMatch = watchPage.match(/"jsUrl":"([^"]+)"/)
    const scriptUrl = jsUrlMatch?.[1]
    if (!scriptUrl) {
      logger(
        'warn',
        'YouTube-Cipher',
        'Could not find jsUrl in watch page. Player script fetching failed.'
      )
      return null
    }

    return `https://www.youtube.com${scriptUrl.replace(/\/[a-z]{2}_[A-Z]{2}\//, '/en_US/')}`
  }

  private async _fetchFallbackPlayerScriptUrl(
    _videoId: string
  ): Promise<string | null> {
    const userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
    const candidates = [
      'https://music.youtube.com',
      'https://www.youtube.com/tv_config?action_get_config=true&client=lb4&theme=cl'
    ]

    for (const url of candidates) {
      for (const withProxy of [true, false]) {
        const proxy = withProxy ? this.pickProxy(true) : undefined
        const start = Date.now()
        let res: Awaited<ReturnType<typeof makeRequest>>
        try {
          res = await makeRequest(url, {
            method: 'GET',
            headers: { 'User-Agent': userAgent },
            proxy
          })
        } catch {
          this.reportProxyStatus(proxy, false, 500, Date.now() - start)
          continue
        }
        const { body, error, statusCode } = res
        this.reportProxyStatus(
          proxy,
          !error && statusCode === 200,
          statusCode ?? 500,
          Date.now() - start
        )
        if (error || statusCode !== 200 || !body) continue

        const content =
          typeof body === 'string' ? body : JSON.stringify(body as unknown)
        const jsUrl =
          content.match(/"jsUrl":"([^"]+)"/)?.[1] ??
          content.match(/(\/s\/player\/[^"]+\.js)/)?.[1]
        if (!jsUrl) continue

        const normalized = jsUrl.startsWith('http')
          ? jsUrl
          : `https://www.youtube.com${jsUrl.replace(/\/[a-z]{2}_[A-Z]{2}\//, '/en_US/')}`
        logger(
          'info',
          'YouTube-Cipher',
          `Obtained player script via fallback ${url} (proxy=${!!withProxy}): ${normalized}`
        )
        this.nodelink.credentialManager?.set(
          'yt_player_script_url',
          normalized,
          CACHE_DURATION_MS
        )
        return normalized
      }
    }
    logger(
      'warn',
      'YouTube-Cipher',
      'All fallback endpoints failed to provide player script URL'
    )
    return null
  }
}
