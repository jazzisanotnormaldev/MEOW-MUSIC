
import type {
  SourceResult,
  TrackData,
  TrackInfo,
  WorkerNodeLink
} from '../../../typings/sources/source.types.ts'
import type {
  ICipherManager,
  IOAuth,
  YouTubeClientContext,
  YouTubeContext
} from '../../../typings/sources/youtube.types.ts'
import type { YouTubeSearchResponse } from '../../../typings/sources/youtubeClient.types.ts'
import type { HttpProxyConfig } from '../../../typings/utils.types.ts'
import { logger, makeRequest } from '../../../utils.ts'
import {
  BaseClient,
  buildTrack,
  checkURLType,
  extractPlaylistSelection,
  YOUTUBE_CONSTANTS
} from '../common.ts'

export default class AndroidVR_OAUTH extends BaseClient {
  constructor(nodelink: WorkerNodeLink, oauth: IOAuth | null) {
    super(nodelink, 'AndroidVR_OAUTH', oauth)
  }

  override getClient(context: YouTubeContext): YouTubeClientContext {
    return {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        userAgent:
          'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        deviceMake: 'Meta',
        osName: 'Android',
        osVersion: '12L',
        androidSdkVersion: '32',
        hl: context.client.hl,
        gl: context.client.gl,
        visitorData: context.client.visitorData
      },
      user: { lockedSafetyMode: false },
      request: { useSsl: true }
    }
  }

  override requirePlayerScript(): boolean {
    return false
  }

  override requiresOAuth(): boolean {
    return true
  }

  override async getAuthHeaders(): Promise<Record<string, string>> {
    const headers = await super.getAuthHeaders()
    if (!headers.Authorization) {
      throw new Error(
        'AndroidVR_OAUTH could not obtain a YouTube access token.'
      )
    }
    return headers
  }

  override async search(
    query: string,
    _type: string,
    context: YouTubeContext
  ): Promise<SourceResult> {
    const sourceName = 'youtube'

    const requestBody = {
      context: this.getClient(context),
      query: query,
      params: 'EgIQAQ%3D%3D'
    }

    try {
      const {
        body: searchResultRaw,
        error,
        statusCode
      } = await makeRequest(
        'https://youtubei.googleapis.com/youtubei/v1/search',
        {
          method: 'POST',
          headers: {
            'User-Agent': this.getClient(context).client.userAgent,
            'X-Goog-Api-Format-Version': '2'
          },
          body: requestBody,
          disableBodyCompression: true,
          proxy: this.getProxy()
        }
      )

      const searchResult = searchResultRaw as YouTubeSearchResponse

      if (error || statusCode !== 200) {
        const message =
          error ||
          `Failed to load results from ${sourceName}. Status: ${statusCode}`
        logger('error', 'youtube-AndroidVR_OAUTH', message)
        return {
          loadType: 'error',
          exception: { message, severity: 'common', cause: 'Upstream' }
        }
      }

      if (!searchResult) {
        logger(
          'debug',
          'youtube-AndroidVR_OAUTH',
          `Empty search result for '${query}'.`
        )
        return { loadType: 'empty', data: {} }
      }

      if (searchResult.error) {
        logger(
          'error',
          'youtube-AndroidVR_OAUTH',
          `Error from ${sourceName} search API: ${searchResult.error.message}`
        )
        return {
          loadType: 'error',
          exception: {
            message: searchResult.error.message,
            severity: 'fault',
            cause: 'Upstream'
          }
        }
      }

      const tracks: TrackData[] = []
      const allSections = searchResult.contents?.sectionListRenderer?.contents
      const lastIdx = (allSections?.length ?? 0) - 1
      let videos = allSections?.[lastIdx]?.itemSectionRenderer?.contents

      if (!videos || videos.length === 0) {
        logger(
          'debug',
          'youtube-AndroidVR_OAUTH',
          `No matches found on ${sourceName} for: ${query}`
        )
        return { loadType: 'empty', data: {} }
      }

      const maxResults =
        (this.config.search.maxResults as number | undefined) || 10
      if (videos.length > maxResults) {
        let count = 0
        videos = videos.filter((video) => {
          const isValid = video.videoRenderer || video.compactVideoRenderer
          if (isValid && count < maxResults) {
            count++
            return true
          }
          return false
        })
      }

      for (const videoData of videos) {
        const track = await buildTrack(
          videoData,
          sourceName,
          null,
          null,
          this.config.experimental.enableHoloTracks as boolean | undefined
        )
        if (track) {
          tracks.push(track)
        }
      }

      if (tracks.length === 0) {
        logger(
          'debug',
          'youtube-AndroidVR_OAUTH',
          `No processable tracks found on ${sourceName} for: ${query}`
        )
        return { loadType: 'empty', data: {} }
      }

      return { loadType: 'search', data: tracks }
    } catch (e: unknown) {
      logger(
        'error',
        'youtube-AndroidVR_OAUTH',
        `Exception during search for '${query}': ${e instanceof Error ? e.message : String(e)}`
      )
      return {
        loadType: 'error',
        exception: {
          message: e instanceof Error ? e.message : String(e),
          severity: 'fault',
          cause: 'Exception'
        }
      }
    }
  }

  override async resolve(
    url: string,
    _type: string,
    context: YouTubeContext,
    cipherManager: ICipherManager | null
  ): Promise<SourceResult> {
    const sourceName = 'youtube'
    const urlType = checkURLType(url, 'youtube')
    const apiEndpoint = 'https://youtubei.googleapis.com'

    switch (urlType) {
      case YOUTUBE_CONSTANTS.VIDEO:
      case YOUTUBE_CONSTANTS.SHORTS: {
        const idPattern = /(?:v=|\/shorts\/|youtu\.be\/)([^&?]+)/
        const videoIdMatch = url.match(idPattern)
        if (!videoIdMatch?.[1]) {
          logger(
            'error',
            'youtube-AndroidVR_OAUTH',
            `Could not parse video ID from URL: ${url}`
          )
          return {
            loadType: 'error',
            exception: {
              message: 'Invalid video URL.',
              severity: 'common',
              cause: 'Input'
            }
          }
        }
        const videoId = videoIdMatch[1]

        const { body: playerResponse, statusCode } =
          await this._makePlayerRequest(
            videoId,
            context,
            await this.getAuthHeaders(),
            cipherManager
          )

        if (statusCode !== 200) {
          const message = `Failed to load video/short player data. Status: ${statusCode}`
          logger('error', 'youtube-AndroidVR_OAUTH', message)
          return {
            loadType: 'error',
            exception: { message, severity: 'common', cause: 'Upstream' }
          }
        }

        return await this._handlePlayerResponse(
          playerResponse,
          sourceName,
          videoId
        )
      }

      case YOUTUBE_CONSTANTS.PLAYLIST: {
        const {
          playlistId,
          videoId: currentVideoId,
          targetIndex
        } = extractPlaylistSelection(url)

        if (!playlistId) {
          logger(
            'error',
            'youtube-AndroidVR_OAUTH',
            `Could not parse playlist ID from URL: ${url}`
          )
          return {
            loadType: 'error',
            exception: {
              message: 'Invalid playlist URL.',
              severity: 'common',
              cause: 'Input'
            }
          }
        }

        const requestBody: Record<string, unknown> = {
          context: this.getClient(context),
          playlistId,
          contentCheckOk: true,
          racyCheckOk: true
        }
        if (playlistId.startsWith('RD') && currentVideoId) {
          requestBody.videoId = currentVideoId
        }
        const { body: playlistResponse, statusCode } = await makeRequest(
          `${apiEndpoint}/youtubei/v1/next`,
          {
            headers: { 'User-Agent': this.getClient(context).client.userAgent },
            body: requestBody,
            method: 'POST',
            disableBodyCompression: true,
            proxy: this.getProxy()
          }
        )

        if (statusCode !== 200) {
          const errMsg = `Failed to fetch playlist. Status: ${statusCode}`
          logger(
            'error',
            'youtube-AndroidVR_OAUTH',
            `Error loading playlist ${playlistId}: ${errMsg}`
          )
          return {
            loadType: 'error',
            exception: {
              message: errMsg,
              severity: 'common',
              cause: 'Upstream'
            }
          }
        }

        return await this._handlePlaylistResponse(
          playlistId,
          currentVideoId,
          playlistResponse,
          sourceName,
          context,
          targetIndex
        )
      }

      default:
        return { loadType: 'empty', data: {} }
    }
  }

  override async getTrackUrl(
    decodedTrack: TrackInfo,
    context: YouTubeContext,
    cipherManager: ICipherManager | null,
    itag?: number | string,
    proxy?: HttpProxyConfig
  ): Promise<Record<string, unknown>> {
    const sourceName = decodedTrack.sourceName || 'youtube'
    logger(
      'debug',
      'youtube-AndroidVR_OAUTH',
      `Getting stream URL for: ${decodedTrack.title} (ID: ${decodedTrack.identifier}) on ${sourceName}`
    )

    const { body: playerResponse, statusCode } = await this._makePlayerRequest(
      decodedTrack.identifier,
      context,
      await this.getAuthHeaders(),
      cipherManager,
      proxy
    )

    if (statusCode !== 200) {
      const message = `Failed to get player data for stream. Status: ${statusCode}`
      logger('error', 'youtube-AndroidVR_OAUTH', message)
      return {
        loadType: 'error',
        exception: { message, severity: 'common', cause: 'Upstream' }
      }
    }

    return await this._extractStreamData(
      playerResponse,
      decodedTrack,
      context,
      cipherManager,
      itag
    )
  }
}
