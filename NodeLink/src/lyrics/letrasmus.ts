import type {
  LetrasLyricsTrackInfo,
  LetrasMusLyricsResult,
  LetrasOmqLyricPayload,
  LetrasSolrDoc,
  LetrasSolrResponse,
  LetrasSubtitleApiResponse,
  LetrasSubtitleRawEntry,
  LetrasTranslationLanguageEntry
} from '../typings/lyrics/letrasmus.types.ts'
import type { LyricsLine } from '../typings/lyrics/musixmatch.types.ts'
import { http1makeRequest, logger } from '../utils.ts'

const SOLR_ENDPOINT = 'https://solr.sscdn.co/letras/m1/'

const decodeHtml = (text?: string): string => {
  if (!text) return text || ''
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
}

const cleanText = (text?: string): string => {
  if (!text) return ''
  let cleaned = decodeHtml(text)
  cleaned = cleaned.replace(/\[[^\]]*\]/g, '').replace(/\([^)]*\)/g, '')
  return cleaned.trim()
}

const parseJsonp = (body?: string): LetrasSolrResponse | null => {
  if (!body) return null
  const trimmed = body.trim()
  if (trimmed.startsWith('LetrasSug(') && trimmed.endsWith(')')) {
    return JSON.parse(
      trimmed.slice('LetrasSug('.length, -1)
    ) as LetrasSolrResponse
  }
  const start = trimmed.indexOf('(')
  const end = trimmed.lastIndexOf(')')
  if (start !== -1 && end > start) {
    return JSON.parse(trimmed.slice(start + 1, end)) as LetrasSolrResponse
  }
  return JSON.parse(trimmed) as LetrasSolrResponse
}

const normalize = (text?: string): string =>
  (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const extractOmqLyric = (html: string): LetrasOmqLyricPayload | null => {
  const match = html.match(/_omq\.push\(\['ui\/lyric',\s*({[\s\S]*?})\s*,/i)
  if (!match) return null
  try {
    return JSON.parse(match[1] || '{}') as LetrasOmqLyricPayload
  } catch {
    return null
  }
}

const extractLyricOriginal = (html: string): string[] | null => {
  const match = html.match(
    /<div class="lyric-original[^>]*">([\s\S]*?)<\/div>/i
  )
  if (!match) return null
  let text = match[1] || ''
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/p>/gi, '\n')
  text = text.replace(/<[^>]+>/g, '')
  return text.split('\n').map(cleanText).filter(Boolean)
}

const extractTranslationLanguages = (
  html: string
): LetrasTranslationLanguageEntry[] => {
  const match = html.match(
    /window\.__translationLanguages\s*=\s*(\[[\s\S]*?\]);/i
  )
  if (!match) return []
  try {
    const parsed = JSON.parse(match[1] || '[]')
    return Array.isArray(parsed)
      ? (parsed as LetrasTranslationLanguageEntry[])
      : []
  } catch {
    return []
  }
}

const normalizeLang = (lang?: string): string | null => {
  if (!lang) return null
  const cleaned = lang.toLowerCase().replace('-', '_')
  if (cleaned.startsWith('pt')) return 'pt'
  if (cleaned.startsWith('en')) return 'en'
  if (cleaned.startsWith('es')) return 'es'
  if (cleaned.startsWith('de')) return 'de'
  if (cleaned.startsWith('fr')) return 'fr'
  if (cleaned.startsWith('nl')) return 'nl'
  return cleaned
}

const buildTranslationUrl = (
  entry: LetrasTranslationLanguageEntry
): string | null => {
  if (!entry?.url?.artist || !entry?.url?.song || !entry?.url?.translation) {
    return null
  }
  return `https://www.letras.mus.br/${entry.url.artist}/${entry.url.song}/${entry.url.translation}`
}

const parseSubtitle = (subtitle: string): LyricsLine[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(subtitle)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  return parsed
    .map((entry) => {
      if (!Array.isArray(entry) || entry.length < 3) return null
      const tuple = entry as LetrasSubtitleRawEntry
      const text = cleanText(String(tuple[0] || ''))
      const start = Number.parseFloat(String(tuple[1] || 'NaN'))
      const end = Number.parseFloat(String(tuple[2] || 'NaN'))
      if (!text || Number.isNaN(start) || Number.isNaN(end)) return null
      return {
        text,
        time: Math.round(start * 1000),
        duration: Math.max(0, Math.round((end - start) * 1000))
      }
    })
    .filter((line): line is LyricsLine => line !== null)
}

const buildTrackUrl = (dns: string, url: string): string =>
  `https://www.letras.mus.br/${dns}/${url}/`

const findBestDoc = (
  docs: LetrasSolrDoc[],
  title: string,
  author: string
): LetrasSolrDoc | null => {
  const wantedTitle = normalize(title)
  const wantedAuthor = normalize(author)
  const candidates = docs.filter(
    (doc) => doc?.t === '2' && doc?.dns && doc?.url
  )
  let best =
    candidates.find(
      (doc) =>
        normalize(doc.txt) === wantedTitle &&
        normalize(doc.art) === wantedAuthor
    ) || null

  if (!best) {
    best = candidates.find((doc) => normalize(doc.txt) === wantedTitle) || null
  }

  return best || candidates[0] || null
}

export default class LetrasMusLyrics {
  public readonly nodelink: object

  public constructor(nodelink: object) {
    this.nodelink = nodelink
  }

  public async setup(): Promise<boolean> {
    return true
  }

  private async _fetchHtml(url: string): Promise<string | null> {
    const { body, statusCode, error } = await http1makeRequest(url, {
      method: 'GET'
    })
    if (error || statusCode !== 200 || !body) return null
    return typeof body === 'string' ? body : String(body)
  }

  private async _findLetrasPage(
    trackInfo: LetrasLyricsTrackInfo
  ): Promise<string | null> {
    if (trackInfo?.uri && trackInfo.sourceName === 'letrasmus') {
      return trackInfo.uri
    }

    const query = `${trackInfo.title} ${trackInfo.author}`.trim()
    const url = `${SOLR_ENDPOINT}?q=${encodeURIComponent(query)}&wt=json&callback=LetrasSug`
    const { body, statusCode, error } = await http1makeRequest(url, {
      method: 'GET'
    })
    if (error || statusCode !== 200 || !body || typeof body !== 'string')
      return null

    const parsed = parseJsonp(body)
    const docs = parsed?.response?.docs || []
    const best = findBestDoc(
      docs,
      trackInfo.title || '',
      trackInfo.author || ''
    )
    if (!best?.dns || !best.url) return null
    return buildTrackUrl(best.dns, best.url)
  }

  public async getLyrics(
    trackInfo: LetrasLyricsTrackInfo,
    language?: string
  ): Promise<LetrasMusLyricsResult> {
    try {
      const pageUrl = await this._findLetrasPage(trackInfo)
      if (!pageUrl) return { loadType: 'empty', data: {} }

      const html = await this._fetchHtml(pageUrl)
      if (!html) return { loadType: 'empty', data: {} }

      const omq = extractOmqLyric(html)
      const letrasId = omq?.ID
      const youtubeId = omq?.YoutubeID
      const originalLang = omq?.SongLanguage || null

      const requestedLang = normalizeLang(language)
      if (requestedLang) {
        const translations = extractTranslationLanguages(html)
        const entry =
          translations.find(
            (item) =>
              normalizeLang(item.languageCode) === requestedLang ||
              (item.languageCode || '').toLowerCase().startsWith(requestedLang)
          ) || null

        const translationUrl = entry ? buildTranslationUrl(entry) : null
        if (!translationUrl) return { loadType: 'empty', data: {} }

        const translationHtml = await this._fetchHtml(translationUrl)
        if (!translationHtml) return { loadType: 'empty', data: {} }

        const translatedLines = extractLyricOriginal(translationHtml)
        if (!translatedLines || translatedLines.length === 0) {
          return { loadType: 'empty', data: {} }
        }

        return {
          loadType: 'lyrics',
          data: {
            name: omq?.Name || trackInfo.title || 'Unknown',
            synced: false,
            language: {
              requested: language || null,
              resolved: requestedLang,
              type: 'translation'
            },
            lines: translatedLines.map((text) => ({
              text,
              time: 0,
              duration: 0
            }))
          }
        }
      }

      if (letrasId && youtubeId) {
        const apiUrl = `https://www.letras.mus.br/api/v2/subtitle/${letrasId}/${youtubeId}/`
        const { body: apiBody, statusCode } = await http1makeRequest(apiUrl, {
          method: 'GET'
        })

        const parsedApiBody =
          typeof apiBody === 'string'
            ? (JSON.parse(apiBody) as LetrasSubtitleApiResponse)
            : (apiBody as LetrasSubtitleApiResponse | undefined)

        if (
          statusCode === 200 &&
          parsedApiBody?.status !== 'not found' &&
          parsedApiBody?.Original?.Subtitle
        ) {
          const lines = parseSubtitle(parsedApiBody.Original.Subtitle)
          if (lines.length) {
            return {
              loadType: 'lyrics',
              data: {
                name: omq?.Name || trackInfo.title || 'Unknown',
                synced: true,
                language: {
                  requested: null,
                  resolved: originalLang,
                  type: 'original'
                },
                lines
              }
            }
          }
        }
      }

      const plainLines = extractLyricOriginal(html)
      if (!plainLines || plainLines.length === 0) {
        return { loadType: 'empty', data: {} }
      }

      return {
        loadType: 'lyrics',
        data: {
          name: omq?.Name || trackInfo.title || 'Unknown',
          synced: false,
          language: {
            requested: null,
            resolved: originalLang,
            type: 'original'
          },
          lines: plainLines.map((text) => ({ text, time: 0, duration: 0 }))
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      logger('error', 'Lyrics', `Letras lyrics error: ${message}`)
      return {
        loadType: 'error',
        data: { message, severity: 'fault' }
      }
    }
  }
}
