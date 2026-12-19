import type {
  LyricsLine,
  LyricsResult,
  TrackInfo
} from '../typings/lyrics/musixmatch.types.ts'
import { logger, makeRequest } from '../utils.ts'

const CLEAN_PATTERNS = [
  /\s*\([^)]*(?:official|lyrics?|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.)[^)]*\)/gi,
  /\s*\[[^\]]*(?:official|lyrics?|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.)[^\]]*\]/gi,
  /\s*-\s*Topic$/i,
  /VEVO$/i
] as const

const GENIUS_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json, text/html;q=0.9, */*;q=0.8'
} as const

const PRELOADED_STATE_REGEX =
  /<script[^>]*>\s*window\.__PRELOADED_STATE__\s*=\s*JSON\.parse\((.+?)\);\s*<\/script>/s
const BREAK_TAG_REGEX = /<br\s*\/?>/gi
const HTML_TAG_REGEX = /<[^>]*>/g
const HTML_ENTITY_REGEX = /&(?:amp|quot|apos|lt|gt|#39|#x27);/gi

type JsonValue = JsonRecord | JsonValue[] | string | number | boolean | null

interface JsonRecord {
  [key: string]: JsonValue | undefined
}

interface GeniusSearchHit {
  path: string
}

interface GeniusSongPage {
  lyricsData: {
    body: {
      html: string | null
    } | null
  } | null
}

interface GeniusPreloadedState {
  songPage: GeniusSongPage | null
}

type GeniusNodeLink = object

function cleanMetadata(text: string): string {
  let result = text

  for (const pattern of CLEAN_PATTERNS) {
    result = result.replace(pattern, '')
  }

  return result.trim()
}

function getRecordValue(
  record: JsonRecord | null,
  key: string
): JsonValue | undefined {
  return record?.[key]
}

function getRecordFromValue(value: JsonValue | undefined): JsonRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }

  return value
}

function getString(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null
}

function getArray(value: JsonValue | undefined): JsonValue[] | null {
  return Array.isArray(value) ? value : null
}

function getErrorMessage(error: Error | string): string {
  return error instanceof Error ? error.message : error
}

export default class GeniusLyrics {
  public readonly nodelink: GeniusNodeLink

  public constructor(nodelink: GeniusNodeLink) {
    this.nodelink = nodelink
  }

  public async setup(): Promise<boolean> {
    return true
  }

  private buildSearchQuery(trackInfo: TrackInfo): {
    query: string
    title: string
    author: string
  } {
    const title = cleanMetadata(trackInfo.title)
    const author = cleanMetadata(trackInfo.author)
    const query =
      author.length > 0 && !title.toLowerCase().startsWith(author.toLowerCase())
        ? `${title} ${author}`
        : title

    return { query, title, author }
  }

  private extractSearchHitPath(
    body: string | JsonValue | JsonValue[] | null | undefined
  ): string | null {
    const payload =
      typeof body === 'string' ? (JSON.parse(body) as JsonValue) : body
    const rootRecord = getRecordFromValue(payload ?? undefined)
    const responseRecord = getRecordFromValue(
      getRecordValue(rootRecord, 'response')
    )
    const sections = getArray(getRecordValue(responseRecord, 'sections'))

    if (!sections) {
      return null
    }

    for (const sectionValue of sections) {
      const sectionRecord = getRecordFromValue(sectionValue)
      const type = getString(getRecordValue(sectionRecord, 'type'))

      if (type !== 'song') {
        continue
      }

      const hits = getArray(getRecordValue(sectionRecord, 'hits'))
      if (!hits || hits.length === 0) {
        continue
      }

      const firstHit = getRecordFromValue(hits[0])
      const resultRecord = getRecordFromValue(
        getRecordValue(firstHit, 'result')
      )
      const path = getString(getRecordValue(resultRecord, 'path'))

      if (path) {
        const hit: GeniusSearchHit = { path }
        return hit.path
      }
    }

    return null
  }

  private extractPreloadedState(html: string): GeniusPreloadedState | null {
    const scriptMatch = html.match(PRELOADED_STATE_REGEX)
    const jsonParseArgument = scriptMatch?.[1]

    if (!jsonParseArgument) {
      return null
    }

    try {
      const parseFunction = new Function(
        `return JSON.parse(${jsonParseArgument})`
      ) as () => JsonValue
      const payload = parseFunction()
      return this.toPreloadedState(payload)
    } catch (error) {
      const message = getErrorMessage(
        error instanceof Error ? error : String(error)
      )
      logger('debug', 'Lyrics', `Failed to parse Genius page state: ${message}`)
      return null
    }
  }

  private toPreloadedState(value: JsonValue): GeniusPreloadedState | null {
    const rootRecord = getRecordFromValue(value)
    const songPageRecord = getRecordFromValue(
      getRecordValue(rootRecord, 'songPage')
    )
    const lyricsDataRecord = getRecordFromValue(
      getRecordValue(songPageRecord, 'lyricsData')
    )
    const bodyRecord = getRecordFromValue(
      getRecordValue(lyricsDataRecord, 'body')
    )
    const lyricsHtml = getString(getRecordValue(bodyRecord, 'html'))

    return {
      songPage: {
        lyricsData: {
          body: {
            html: lyricsHtml
          }
        }
      }
    }
  }

  private decodeHtmlEntities(text: string): string {
    return text.replace(HTML_ENTITY_REGEX, (entity) => {
      switch (entity.toLowerCase()) {
        case '&amp;':
          return '&'
        case '&quot;':
          return '"'
        case '&apos;':
        case '&#39;':
        case '&#x27;':
          return "'"
        case '&lt;':
          return '<'
        case '&gt;':
          return '>'
        default:
          return entity
      }
    })
  }

  private parseLyricsLines(lyricsHtml: string): LyricsLine[] {
    return lyricsHtml
      .replace(BREAK_TAG_REGEX, '\n')
      .replace(HTML_TAG_REGEX, '')
      .split('\n')
      .map((line) => this.decodeHtmlEntities(line).trim())
      .filter((line) => line.length > 0)
      .map(
        (text): LyricsLine => ({
          text,
          time: 0,
          duration: 0
        })
      )
  }

  public async getLyrics(trackInfo: TrackInfo): Promise<LyricsResult> {
    const { query } = this.buildSearchQuery(trackInfo)

    logger('debug', 'Lyrics', `Searching Genius for: ${query}`)

    try {
      const searchResponse = await makeRequest(
        `https://genius.com/api/search/multi?q=${encodeURIComponent(query)}`,
        {
          method: 'GET',
          headers: { ...GENIUS_HEADERS }
        }
      )

      if (searchResponse.error) {
        throw new Error(searchResponse.error)
      }

      if (searchResponse.statusCode !== 200) {
        throw new Error(
          `Unexpected Genius search status code: ${searchResponse.statusCode}`
        )
      }

      const songPath = this.extractSearchHitPath(
        searchResponse.body as
          | string
          | JsonValue
          | JsonValue[]
          | null
          | undefined
      )

      if (!songPath) {
        return { loadType: 'empty', data: {} }
      }

      const songPageResponse = await makeRequest(
        `https://genius.com${songPath}`,
        {
          method: 'GET',
          headers: { ...GENIUS_HEADERS }
        }
      )

      if (songPageResponse.error) {
        throw new Error(songPageResponse.error)
      }

      if (songPageResponse.statusCode !== 200) {
        throw new Error(
          `Unexpected Genius page status code: ${songPageResponse.statusCode}`
        )
      }

      const songPageHtml =
        typeof songPageResponse.body === 'string' ? songPageResponse.body : ''
      const preloadedState = this.extractPreloadedState(songPageHtml)
      const lyricsHtml = preloadedState?.songPage?.lyricsData?.body?.html

      if (!lyricsHtml) {
        return { loadType: 'empty', data: {} }
      }

      const lines = this.parseLyricsLines(lyricsHtml)

      if (lines.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      return {
        loadType: 'lyrics',
        data: {
          name: 'original',
          synced: false,
          lines
        }
      }
    } catch (error) {
      const message = getErrorMessage(
        error instanceof Error ? error : String(error)
      )

      logger(
        'error',
        'Lyrics',
        `Failed to fetch lyrics from Genius: ${message}`
      )

      return {
        loadType: 'error',
        data: {
          message,
          severity: 'fault'
        }
      }
    }
  }
}
