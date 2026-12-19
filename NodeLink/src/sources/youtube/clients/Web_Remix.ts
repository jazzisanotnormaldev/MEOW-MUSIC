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
import type {
  YouTubeNextResponse,
  YouTubeSearchResponse,
  YouTubeSearchTabContent
} from '../../../typings/sources/youtubeClient.types.ts'
import { logger, makeRequest } from '../../../utils.ts'
import {
  BaseClient,
  buildTrack,
  checkURLType,
  extractPlaylistSelection,
  YOUTUBE_CONSTANTS
} from '../common.ts'

export default class WebRemix extends BaseClient {
  constructor(nodelink: WorkerNodeLink, oauth: IOAuth | null) {
    super(nodelink, 'WEB_REMIX', oauth)
  }

  override getClient(context: YouTubeContext): YouTubeClientContext {
    return {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: '1.20260721.00.00',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) YouTubeMusic/3.12.0 Chrome/148.0.7778.271 Electron/42.5.0 Safari/537.36',
        hl: context.client.hl,
        gl: context.client.gl,
        applicationState: 'ACTIVE'
      },
      user: { lockedSafetyMode: false },
      request: { useSsl: true }
    }
  }

  override requirePlayerScript(): boolean {
    return false
  }

  override requiresOAuth(): boolean {
    return false
  }

  override async search(
    query: string,
    type: string,
    context: YouTubeContext
  ): Promise<SourceResult> {
    const sourceName = 'ytmusic'

    let params = 'EgWKAQIIAWoQEAQQAxAJEAUQChAQEBUQEQ%3D%3D' // Default (Tracks)
    if (type === 'playlist') params = 'EgeKAQQoAEABahAQBBADEAkQBRAKEBAQFRAR'
    if (type === 'album') params = 'EgWKAQIYAWoQEAQQAxAJEAUQChAQEBUQEQ%3D%3D'
    if (type === 'artist') params = 'EgWKAQIgAWoQEAQQAxAJEAUQChAQEBUQEQ%3D%3D'

    const requestBody = {
      context: this.getClient(context),
      query: query,
      params
    }

    const {
      body: searchResultRaw,
      error,
      statusCode
    } = await makeRequest(
      'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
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

    if (error || statusCode !== 200) {
      const message =
        error ||
        `Failed to load results from ${sourceName}. Status: ${statusCode}`
      logger('error', 'YouTube-Music', message)
      return {
        loadType: 'error',
        exception: { message, severity: 'common', cause: 'Upstream' }
      }
    }

    const searchResult = searchResultRaw as YouTubeSearchResponse

    if (searchResult.error) {
      logger(
        'error',
        'YouTube-Music',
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

    const tabContent: YouTubeSearchTabContent | undefined =
      searchResult.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer
        ?.content

    const _loggedVideoData = false
    const tracks: TrackData[] = []
    let videos: unknown[] | null = null

    const findShelf = (
      contents: unknown[] | null | undefined
    ): unknown[] | null => {
      if (!Array.isArray(contents)) return null
      for (const section of contents) {
        const sec = section as Record<string, unknown>
        if (sec.musicShelfRenderer) {
          return (sec.musicShelfRenderer as Record<string, unknown>).contents as
            | unknown[]
            | null
        }
      }
      return null
    }

    if (tabContent?.sectionListRenderer) {
      videos = findShelf(tabContent.sectionListRenderer.contents)
    }

    if (
      !videos &&
      tabContent?.musicSplitViewRenderer?.mainContent?.sectionListRenderer
    ) {
      videos = findShelf(
        tabContent.musicSplitViewRenderer.mainContent.sectionListRenderer
          .contents
      )
    }

    if (!videos || videos.length === 0) {
      logger(
        'debug',
        'YouTube-Music',
        `No matches found on ${sourceName} for: ${query}`
      )
      return { loadType: 'empty', data: {} }
    }

    for (const video of videos) {
      const v = video as Record<string, unknown>
      const renderer =
        v.musicResponsiveListItemRenderer ||
        v.musicTwoColumnItemRenderer ||
        (v.videoId ? v : null)
      if (!renderer) {
        continue
      }

      const track = await buildTrack(
        video as Parameters<typeof buildTrack>[0],
        'ytmusic',
        'ytmusic',
        searchResult as Record<string, unknown>
      )
      if (track) {
        tracks.push(track)
      }
    }

    return { loadType: 'search', data: tracks }
  }

  override async resolve(
    url: string,
    _type: string,
    context: YouTubeContext,
    cipherManager: ICipherManager | null
  ): Promise<SourceResult> {
    const sourceName = 'ytmusic'
    const urlType = checkURLType(url, sourceName)
    const _apiEndpoint = this.getApiEndpoint()

    switch (urlType) {
      case YOUTUBE_CONSTANTS.VIDEO:
      case YOUTUBE_CONSTANTS.SHORTS: {
        const idPattern = /(?:v=|\/shorts\/|youtu\.be\/)([^&?]+)/
        const videoIdMatch = url.match(idPattern)
        if (!videoIdMatch?.[1]) {
          logger(
            'error',
            'YouTube-Music',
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
          await this._makePlayerRequest(videoId, context, {}, cipherManager)

        if (statusCode !== 200) {
          const message = `Failed to load video/short player data. Status: ${statusCode}`
          logger('error', 'YouTube-Music', message)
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
          return { loadType: 'empty', data: {} }
        }

        const body: Record<string, unknown> = {
          context: this.getClient(context),
          playlistId,
          enablePersistentPlaylistPanel: true,
          isAudioOnly: true
        }
        if (currentVideoId) {
          body.videoId = currentVideoId
        }

        const { body: resRaw, statusCode } = await makeRequest(
          'https://music.youtube.com/youtubei/v1/next',
          {
            method: 'POST',
            body,
            headers: {
              'User-Agent': this.getClient(context).client.userAgent,
              'X-Goog-Api-Format-Version': '2'
            },
            disableBodyCompression: true,
            proxy: this.getProxy()
          }
        )

        if (statusCode !== 200 || !resRaw) {
          return { loadType: 'empty', data: {} }
        }

        const res = resRaw as YouTubeNextResponse

        return await this._handlePlaylistResponse(
          playlistId,
          currentVideoId,
          res,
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
    _decodedTrack: TrackInfo,
    _context: YouTubeContext,
    _cipherManager: ICipherManager | null
  ): Promise<Record<string, unknown>> {
    return {
      loadType: 'error',
      exception: {
        message: 'WebRemix client does not provide direct track URLs.',
        severity: 'common'
      }
    }
  }
}
