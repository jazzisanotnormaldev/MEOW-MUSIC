import type { MeaningLoadResult } from './meaning.types.ts'

export interface WikipediaPage {
  title?: string
  description?: string
  extract?: string
}

export interface WikipediaApiResponse {
  query?: {
    pages?: Record<string, WikipediaPage | undefined>
  }
}

export type WikipediaMeaningResult = Extract<
  MeaningLoadResult,
  { loadType: 'meaning' }
>

export type WikipediaEmptyResult = Extract<
  MeaningLoadResult,
  { loadType: 'empty' }
>
