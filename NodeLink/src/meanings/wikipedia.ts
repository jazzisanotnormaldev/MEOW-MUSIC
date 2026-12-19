import type { MeaningTrackInfo } from '../typings/meanings/meaning.types.ts'
import type {
  WikipediaApiResponse,
  WikipediaEmptyResult,
  WikipediaMeaningResult
} from '../typings/meanings/wikipedia.types.ts'
import { logger, makeRequest } from '../utils.ts'

export default class WikipediaMeaning {
  public readonly nodelink: unknown
  public readonly priority: number

  constructor(nodelink: unknown) {
    this.nodelink = nodelink
    this.priority = 90
  }

  async setup(): Promise<boolean> {
    return true
  }

  private _cleanText(text?: string): string {
    if (!text) return ''
    return text.replace(/<!--[\s\S]*?-->/g, '').trim()
  }

  async getMeaning(
    trackInfo: MeaningTrackInfo,
    language?: string
  ): Promise<WikipediaMeaningResult | WikipediaEmptyResult> {
    const lang = language || 'en'
    const queries: Array<{ type: 'track' | 'artist'; query: string }> = []

    if (trackInfo.title) {
      queries.push({ type: 'track', query: `${trackInfo.title} (song)` })
      queries.push({ type: 'track', query: trackInfo.title })
    }

    if (trackInfo.author) {
      queries.push({ type: 'artist', query: trackInfo.author })
    }

    for (const item of queries) {
      const { type, query } = item
      const encodedQuery = encodeURIComponent(query)
      const url = `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&prop=extracts|description&titles=${encodedQuery}&redirects=1&explaintext=1`

      try {
        const { body, statusCode } = await makeRequest(url, { method: 'GET' })
        const response = body as WikipediaApiResponse | undefined
        const pages = response?.query?.pages
        if (statusCode !== 200 || !pages) continue

        const pageId = Object.keys(pages)[0]
        if (!pageId || pageId === '-1') continue

        const page = pages[pageId]
        if (!page) continue

        const extract = this._cleanText(page.extract)

        if (extract && extract !== '\n') {
          const pageTitle = page.title || query
          return {
            loadType: 'meaning',
            data: {
              title: page.title || null,
              description: page.description || null,
              paragraphs: extract
                .split('\n')
                .filter((line) => line.trim().length > 0),
              url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`,
              translation: null,
              meaningMeta: {
                id: null,
                localeId: null,
                origin: null,
                submittedBy: null,
                reviewedBy: null
              },
              song: {
                title: trackInfo.title || page.title || null,
                artist: trackInfo.author || null,
                youtubeId: null,
                letrasId: null,
                artworkUrl: null
              },
              type
            }
          }
        }
      } catch (e) {
        logger(
          'debug',
          'WikipediaMeaning',
          `Failed to fetch for query "${query}": ${(e as Error).message}`
        )
      }
    }

    return { loadType: 'empty', data: {} }
  }
}
