import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

import type CredentialManager from '../../managers/credentialManager.ts'
import type { NodelinkConfig } from '../../typings/config/config.types.ts'
import type { IOAuth } from '../../typings/sources/youtube.types.ts'
import type {
  YouTubeOAuthDeviceCodeResponse,
  YouTubeOAuthRuntime,
  YouTubeOAuthTokenResponse
} from '../../typings/sources/youtubeClient.types.ts'
import { logger, makeRequest } from '../../utils.ts'

const OAUTH_CLIENTS = {
  TV: {
    cacheKey: 'yt_access_token',
    clientId:
      '861556708454-d6dlm3lh05idd8npek18k6be8ba3oc68.apps.googleusercontent.com',
    clientSecret: 'SboVhoG9s0rNafixCSGGKXAT',
    scopes: 'http://gdata.youtube.com https://www.googleapis.com/auth/youtube'
  },
  AndroidVR_OAUTH: {
    cacheKey: 'yt_vr_access_token',
    clientId:
      '652469312169-4lvs9bnhr9lpns9v451j5oivd81vjvu1.apps.googleusercontent.com',
    clientSecret: '3fTWrBJI5Uojm1TK7_iJCW5Z',
    scopes: 'https://www.googleapis.com/auth/youtube'
  }
} as const

type YouTubeOAuthClientType = keyof typeof OAUTH_CLIENTS

export default class OAuth implements IOAuth {
  nodelink: YouTubeOAuthRuntime
  refreshToken: string[]
  currentTokenIndex: number
  accessToken: string | null
  tokenExpiry: number
  private readonly controller = new AbortController()
  private tokenRequest?: Promise<string | null>
  private readonly oauthConfig: (typeof OAUTH_CLIENTS)[YouTubeOAuthClientType]

  constructor(
    nodelink: YouTubeOAuthRuntime,
    clientType: YouTubeOAuthClientType = 'TV'
  ) {
    this.nodelink = nodelink
    this.oauthConfig = OAUTH_CLIENTS[clientType]

    const clientSettings =
      this.nodelink.options.sources?.youtube?.clients?.settings ?? {}

    const foundToken = clientSettings[clientType]?.refreshToken ?? null

    this.refreshToken = foundToken
      ? Array.isArray(foundToken)
        ? foundToken.filter(
            (token): token is string => typeof token === 'string'
          )
        : [foundToken]
      : []
    this.currentTokenIndex = 0
    this.accessToken = null
    this.tokenExpiry = 0
  }

  hasRefreshToken(): boolean {
    return (
      this.refreshToken.length > 0 &&
      this.refreshToken.some(
        (token) => typeof token === 'string' && token.startsWith('1//')
      )
    )
  }

  async getAccessToken(): Promise<string | null> {
    if (
      this.controller.signal.aborted ||
      !this.refreshToken.length ||
      (this.refreshToken.length === 1 && this.refreshToken[0] === '')
    ) {
      return null
    }

    if (this.accessToken && Date.now() < this.tokenExpiry) {
      return this.accessToken
    }
    this.tokenRequest ??= this.requestAccessToken().finally(() => {
      this.tokenRequest = undefined
    })
    return this.tokenRequest
  }

  private async requestAccessToken(): Promise<string | null> {
    const { signal } = this.controller

    const cachedToken = this.nodelink.credentialManager?.get(
      this.oauthConfig.cacheKey
    )
    if (typeof cachedToken === 'string' && cachedToken.length > 0) {
      this.accessToken = cachedToken
      this.tokenExpiry = Date.now() + 3_500_000
      return this.accessToken
    }

    const maxTokenAttempts = this.refreshToken.length
    let tokensTried = 0

    while (tokensTried < maxTokenAttempts) {
      const currentToken = this.refreshToken[this.currentTokenIndex]
      if (!currentToken) {
        this.currentTokenIndex =
          (this.currentTokenIndex + 1) % this.refreshToken.length
        tokensTried++
        continue
      }

      let attempts = 0
      while (attempts < 3) {
        attempts++
        try {
          const { body, error, statusCode } = await makeRequest(
            'https://www.youtube.com/o/oauth2/token',
            {
              method: 'POST',
              body: {
                client_id: this.oauthConfig.clientId,
                client_secret: this.oauthConfig.clientSecret,
                refresh_token: currentToken,
                grant_type: 'refresh_token'
              },
              signal
            }
          )

          if (signal.aborted) return null
          const response = (body ?? {}) as YouTubeOAuthTokenResponse
          if (
            !error &&
            statusCode === 200 &&
            typeof response.access_token === 'string' &&
            typeof response.expires_in === 'number'
          ) {
            this.accessToken = response.access_token
            this.tokenExpiry = Date.now() + response.expires_in * 1000 - 30000
            this.nodelink.credentialManager?.set(
              this.oauthConfig.cacheKey,
              this.accessToken,
              response.expires_in * 1000 - 30000
            )
            return this.accessToken
          }
        } catch {}

        if (signal.aborted) return null
        try {
          await delay(2000, undefined, { signal })
        } catch {
          return null
        }
      }

      this.currentTokenIndex =
        (this.currentTokenIndex + 1) % this.refreshToken.length
      tokensTried++
    }

    this.accessToken = null
    this.tokenExpiry = 0
    return null
  }

  cleanup(): void {
    this.controller.abort()
    this.accessToken = null
    this.tokenExpiry = 0
  }

  async validateCurrentTokens(): Promise<boolean> {
    if (
      !this.refreshToken.length ||
      (this.refreshToken.length === 1 && this.refreshToken[0] === '')
    ) {
      return false
    }

    const token = await this.getAccessToken()
    if (!token) {
      return false
    }

    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[1m\x1b[32mYOUR refreshtoken IS VALID :)\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[37mSet \x1b[33mgetOAuthToken\x1b[37m to \x1b[31mfalse\x1b[37m if you restarted by accident.\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[37mTo add a fallback token, repeat authorization and append the token to refreshToken.\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    return true
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    const token = await this.getAccessToken()
    if (!token) {
      return {}
    }

    return {
      Authorization: `Bearer ${token}`
    }
  }

  static async acquireRefreshToken(
    clientType: YouTubeOAuthClientType = 'TV'
  ): Promise<string> {
    const oauthConfig = OAUTH_CLIENTS[clientType]
    const { body, error, statusCode } = await makeRequest(
      'https://www.youtube.com/o/oauth2/device/code',
      {
        method: 'POST',
        body: {
          client_id: oauthConfig.clientId,
          scope: oauthConfig.scopes,
          ...(clientType === 'AndroidVR_OAUTH' && {
            device_id: randomUUID().replaceAll('-', ''),
            device_model: 'QUEST3'
          })
        }
      }
    )

    const response = (body ?? {}) as YouTubeOAuthDeviceCodeResponse
    if (
      error ||
      statusCode !== 200 ||
      response.error ||
      typeof response.device_code !== 'string' ||
      typeof response.user_code !== 'string' ||
      typeof response.verification_url !== 'string'
    ) {
      throw new Error(
        `Error obtaining device code: ${error || response.error_description || 'Invalid response'}`
      )
    }

    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[1m\x1b[31mALERT: DO NOT USE YOUR MAIN GOOGLE ACCOUNT! USE A SECONDARY OR BURNER ACCOUNT ONLY!\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[36mTo authorize, visit the following URL in your browser:\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      `\x1b[1m\x1b[32mURL: ${response.verification_url}\x1b[0m`
    )
    logger(
      'info',
      'OAuth',
      `\x1b[36mAnd enter the code: \x1b[1m\x1b[37m${response.user_code}\x1b[0m`
    )
    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )

    const refreshToken = await OAuth.pollForToken(
      response.device_code,
      response.interval ?? 5,
      clientType
    )

    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[1m\x1b[32mAuthorization granted successfully! :)\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[36mCopy your Refresh Token and paste it in your \x1b[1mconfig.ts\x1b[36m:\x1b[0m'
    )
    logger('info', 'OAuth', `\x1b[1m\x1b[37m${refreshToken}\x1b[0m`)
    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m'
    )
    logger('info', 'OAuth', '\x1b[1m\x1b[31mIMPORTANT:\x1b[0m')
    logger(
      'info',
      'OAuth',
      '\x1b[37mAfter pasting the token, set \x1b[33mgetOAuthToken\x1b[37m to \x1b[31mfalse\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[37motherwise the server will keep trying to obtain a new token on every restart.\x1b[0m'
    )
    logger(
      'info',
      'OAuth',
      '\x1b[33mExample settings for your config.ts:\x1b[0m'
    )

    const exampleJson = JSON.stringify(
      {
        sources: {
          youtube: {
            getOAuthToken: false,
            clients: {
              settings: {
                [clientType]: {
                  refreshToken: [refreshToken]
                }
              }
            }
          }
        }
      },
      null,
      2
    )

    logger('info', 'OAuth', `\x1b[32m${exampleJson}\x1b[0m`)
    if (clientType === 'AndroidVR_OAUTH') {
      logger(
        'info',
        'OAuth',
        'If your config already defines clients.resolve and clients.playback, add AndroidVR_OAUTH before AndroidVR in both lists.'
      )
    }
    logger(
      'info',
      'OAuth',
      '\x1b[33m==================================================================\x1b[0m\n'
    )

    return refreshToken
  }

  static async pollForToken(
    deviceCode: string,
    interval: number,
    clientType: YouTubeOAuthClientType = 'TV'
  ): Promise<string> {
    const oauthConfig = OAUTH_CLIENTS[clientType]
    return new Promise((resolve, reject) => {
      const poll = async (): Promise<void> => {
        logger(
          'info',
          'OAuth',
          '\x1b[35m>>> AWAITING...\x1b[0m waiting for token :P'
        )

        try {
          const { body, error, statusCode } = await makeRequest(
            'https://www.youtube.com/o/oauth2/token',
            {
              method: 'POST',
              body: {
                client_id: oauthConfig.clientId,
                client_secret: oauthConfig.clientSecret,
                code: deviceCode,
                grant_type: 'http://oauth.net/grant_type/device/1.0'
              }
            }
          )

          const response = (body ?? {}) as YouTubeOAuthTokenResponse
          if (error || statusCode !== 200 || response.error) {
            if (response.error === 'authorization_pending') {
              setTimeout(poll, interval * 1000)
              return
            }
            if (response.error === 'slow_down') {
              setTimeout(poll, (interval + 5) * 1000)
              return
            }
            if (response.error === 'expired_token') {
              reject(new Error('Authorization code expired.'))
              return
            }
            if (response.error === 'access_denied') {
              reject(new Error('Access denied.'))
              return
            }

            reject(
              new Error(
                `Error during polling: ${response.error_description || error || 'Unknown error'}`
              )
            )
            return
          }

          if (typeof response.refresh_token !== 'string') {
            reject(new Error('Refresh token missing from OAuth response.'))
            return
          }

          logger('info', 'OAuth', '>>> TOKEN RECEIVED :)')
          resolve(response.refresh_token)
        } catch {
          setTimeout(poll, interval * 1000)
        }
      }

      poll()
    })
  }
}

async function handleYouTubeOAuthCLI(
  config: NodelinkConfig,
  getCredentialManagerClass: () => Promise<typeof CredentialManager>
): Promise<void> {
  const request = config.sources?.youtube?.getOAuthToken
  if (request === undefined || request === false) return

  const clientType = request === true ? 'TV' : request
  if (clientType !== 'TV' && clientType !== 'AndroidVR_OAUTH') {
    throw new Error(
      "sources.youtube.getOAuthToken must be false, true, 'TV', or 'AndroidVR_OAUTH'."
    )
  }

  const CredentialManagerClass = await getCredentialManagerClass()
  const credentialManager = new CredentialManagerClass({ options: config })

  const oauthRuntime: YouTubeOAuthRuntime = {
    options: config,
    credentialManager
  }

  const validator = new OAuth(oauthRuntime, clientType)
  await validator.validateCurrentTokens()

  try {
    await OAuth.acquireRefreshToken(clientType)
    process.exit(0)
  } catch (error) {
    const err = error as Error
    logger(
      'error',
      'OAuth',
      `YouTube OAuth token acquisition failed: ${err.message}`
    )
    process.exit(1)
  }
}

export { handleYouTubeOAuthCLI }
