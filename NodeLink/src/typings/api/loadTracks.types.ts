import type { ApiRequest, ApiResponse } from './api.types.ts'

export interface LoadTracksIdentifierGroups {
  source?: string
  query?: string
  local?: string
}

export type LoadTracksTarget =
  | { kind: 'url'; url: string }
  | { kind: 'unifiedSearch'; query: string }
  | { kind: 'search'; source?: string; query: string }

export type LoadTracksWorkerTask = 'resolve' | 'search' | 'unifiedSearch'

export type LoadTracksWorkerPayload =
  | { url: string }
  | { query: string }
  | { source?: string; query: string }

export interface LoadTracksWorkerRequest {
  task: LoadTracksWorkerTask
  payload: LoadTracksWorkerPayload
}

export interface ApiSourceWorkerManager {
  delegate: (
    req: ApiRequest,
    res: ApiResponse,
    task: LoadTracksWorkerTask,
    payload: LoadTracksWorkerPayload
  ) => boolean
}

export interface ApiTrackWorkerManager {
  getBestWorker: () => { id: number }

  execute: (
    worker: { id: number },
    type: 'loadTracks',
    payload: { identifier: string }
  ) => Promise<unknown>
}

export interface ApiTrackSources {
  resolve: (url: string) => Promise<unknown>

  unifiedSearch: (query: string) => Promise<unknown>

  search: (source: string | undefined, query: string) => Promise<unknown>
}

export interface ApiTrackLoaderContext {
  workerManager?: ApiTrackWorkerManager

  sourceWorkerManager?: ApiSourceWorkerManager

  sources?: ApiTrackSources
}
