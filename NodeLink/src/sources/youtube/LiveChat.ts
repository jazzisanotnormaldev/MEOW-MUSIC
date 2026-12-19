import type {
  LiveChatPollResult,
  WorkerNodeLink
} from '../../typings/sources/source.types.ts'
import type {
  YouTubeLiveChatConnection,
  YouTubeLiveChatMessageRenderer,
  YouTubeLiveChatNextResponse,
  YouTubeLiveChatPollResponse,
  YouTubeLiveChatSocket,
  YouTubeLiveChatSource
} from '../../typings/sources/youtubeClient.types.ts'
import type { HttpRequestHeaders } from '../../typings/utils.types.ts'
import { logger, makeRequest } from '../../utils.ts'
import Web from './clients/Web.ts'

export default class LiveChat {
  nodelink: WorkerNodeLink
  source: YouTubeLiveChatSource
  webClient: Web
  apiKey: string
  activeChats: Map<string, true>

  constructor(nodelink: WorkerNodeLink, source: YouTubeLiveChatSource) {
    this.nodelink = nodelink
    this.source = source
    this.webClient = new Web(nodelink, null)
    this.apiKey = 'AIzaSyAO_FJ2SlqI87oz4cl9Sdr_LRIPvS6S8'
    this.activeChats = new Map()
  }

  async getLiveChat(
    videoId: string
  ): Promise<YouTubeLiveChatConnection | null> {
    try {
      const { body, statusCode } = await this.webClient._makeNextRequest(
        videoId,
        this.source.getContext(),
        {}
      )
      const data = (body ?? {}) as YouTubeLiveChatNextResponse
      if (statusCode !== 200 || !body) {
        logger(
          'error',
          'YouTube-LiveChat',
          `Failed to get next data for ${videoId}: Status ${statusCode}`
        )
        return null
      }

      const chatRenderer =
        data.contents?.twoColumnWatchNextResults?.conversationBar
          ?.liveChatRenderer
      let continuation: string | null =
        chatRenderer?.continuations?.[0]?.reloadContinuationData
          ?.continuation ?? null

      if (!continuation) {
        logger(
          'warn',
          'YouTube-LiveChat',
          `No live chat continuation found for ${videoId}`
        )
        return null
      }

      const apiKey =
        data.responseContext?.serviceTrackingParams?.[0]?.serviceInfo?.[0]
          ?.value || this.apiKey

      return {
        poll: async (): Promise<LiveChatPollResult | null> => {
          if (!continuation) {
            return null
          }

          const headers: HttpRequestHeaders = {
            'Content-Type': 'application/json'
          }
          const { body: chatBody, statusCode: pollStatusCode } =
            await makeRequest(
              `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${apiKey}`,
              {
                method: 'POST',
                headers,
                body: {
                  context: this.source.getContext(),
                  continuation
                },
                disableBodyCompression: true,
                proxy: this.source.getProxy()
              }
            )

          if (pollStatusCode !== 200 || !chatBody) {
            logger(
              'warn',
              'YouTube-LiveChat',
              `Polling failed for ${videoId}: Status ${pollStatusCode}`
            )
            return null
          }

          const chatResponse = chatBody as YouTubeLiveChatPollResponse
          const chatContinuation =
            chatResponse.continuationContents?.liveChatContinuation
          if (!chatContinuation) {
            return null
          }

          const nextContinuationData =
            chatContinuation.continuations?.[0]?.invalidationContinuationData ||
            chatContinuation.continuations?.[0]?.timedContinuationData

          continuation = nextContinuationData?.continuation ?? null

          return {
            actions: this.parseActions(chatContinuation.actions ?? []),
            timeoutMs: nextContinuationData?.timeoutMs ?? 5000
          }
        }
      }
    } catch (error) {
      logger(
        'error',
        'YouTube-LiveChat',
        `Error initializing chat for ${videoId}: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }

  parseActions(
    actions: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> {
    const parsed: Array<Record<string, unknown>> = []

    for (const action of actions) {
      const item = (
        action.addChatItemAction as
          | { item?: Record<string, unknown> }
          | undefined
      )?.item
      if (!item) {
        continue
      }

      const renderer =
        (item.liveChatTextMessageRenderer as
          | YouTubeLiveChatMessageRenderer
          | undefined) ||
        (item.liveChatPaidMessageRenderer as
          | YouTubeLiveChatMessageRenderer
          | undefined) ||
        (item.liveChatMembershipItemRenderer as
          | YouTubeLiveChatMessageRenderer
          | undefined) ||
        (item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer as
          | YouTubeLiveChatMessageRenderer
          | undefined)

      if (!renderer) {
        continue
      }

      parsed.push({
        type: item.liveChatTextMessageRenderer
          ? 'text'
          : item.liveChatPaidMessageRenderer
            ? 'paid'
            : item.liveChatMembershipItemRenderer
              ? 'membership'
              : 'gift',
        id: renderer.id,
        timestamp: renderer.timestampUsec,
        author: {
          name:
            renderer.authorName?.simpleText ||
            renderer.headerPrimaryText?.runs
              ?.map((run) => run.text ?? '')
              .join(''),
          id: renderer.authorExternalChannelId,
          photo: renderer.authorPhoto?.thumbnails?.at(-1)?.url,
          badges: renderer.authorBadges?.map(
            (badge) => badge.liveChatAuthorBadgeRenderer?.tooltip
          )
        },
        message:
          renderer.message?.runs?.map((run) => run.text ?? '').join('') ||
          renderer.headerSubtext?.simpleText ||
          renderer.headerSubtext?.runs?.map((run) => run.text ?? '').join(''),
        amount: renderer.purchaseAmountText?.simpleText
      })
    }

    return parsed
  }

  async handleLiveChat(
    videoId: string
  ): Promise<YouTubeLiveChatConnection | null> {
    return this.getLiveChat(videoId)
  }

  async handleConnection(
    socket: YouTubeLiveChatSocket,
    videoId: string
  ): Promise<void> {
    const chatSocket = socket
    logger(
      'info',
      'YouTube-LiveChat',
      `Starting live chat for video: ${videoId}`
    )

    try {
      const chat = await this.getLiveChat(videoId)
      if (!chat) {
        chatSocket.close(1008, 'Could not initialize live chat')
        return
      }

      const chatKey = `${videoId}-${Date.now()}`
      this.activeChats.set(chatKey, true)

      const cleanup = (): void => {
        this.activeChats.delete(chatKey)
        if (chatSocket.readyState === 1) {
          chatSocket.close()
        }
      }

      chatSocket.on('close', () => {
        this.activeChats.delete(chatKey)
      })
      chatSocket.on('error', cleanup)

      while (this.activeChats.has(chatKey)) {
        try {
          const result = await chat.poll()
          if (!result) {
            break
          }

          if (result.actions.length > 0) {
            chatSocket.send(
              JSON.stringify({ op: 'actions', actions: result.actions })
            )
          }

          await new Promise((resolve) =>
            setTimeout(resolve, result.timeoutMs || 5000)
          )
        } catch (error) {
          logger(
            'error',
            'YouTube-LiveChat',
            `Polling error: ${error instanceof Error ? error.message : String(error)}`
          )
          break
        }
      }

      cleanup()
    } catch (error) {
      logger(
        'error',
        'YouTube-LiveChat',
        `Failed to connect: ${error instanceof Error ? error.message : String(error)}`
      )
      chatSocket.close(1011, 'Internal error during initialization')
    }
  }
}
