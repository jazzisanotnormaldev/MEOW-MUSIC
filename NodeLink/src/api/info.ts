import process from 'node:process'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import type { GitInfo, SemverInfo } from '../typings/utils.types.ts'
import { getDependencyVersion, getVersion } from '../utils.ts'

interface InfoFilterFlags {
  [filterName: string]: boolean | undefined
}

interface InfoPluginMeta {
  version?: string

  author?: string
}

interface InfoLoadedPlugin {
  name: string

  path: string

  meta?: InfoPluginMeta
}

interface InfoPluginManager {
  loadedPlugins: Map<string, InfoLoadedPlugin>
}

interface InfoSourceManager {
  sources: Map<string, object>
}

interface InfoRouteRuntime extends ApiNodelinkServer {
  version: string

  gitInfo: GitInfo

  getSourcesFromWorker: () => Promise<string[]>

  workerManager: object | null
  sourceWorkerManager?: object | null

  sources: InfoSourceManager | null

  pluginManager: InfoPluginManager | null

  sourceHealthManager?:
    | import('../managers/sourceHealthManager.ts').default
    | null

  options: ApiNodelinkServer['options'] & {
    filters?: {
      enabled?: InfoFilterFlags
    }
  }
}

interface InfoPluginResponse {
  name: string

  version: string

  author: string | null

  path: string | null
}

interface InfoResponse {
  version: SemverInfo & {
    semver: string
  }

  buildTime: number

  git: GitInfo

  node: string

  voice: {
    name: string

    version: string
  }

  isNodelink: true

  sourceManagers: string[]

  filters: string[]

  plugins: InfoPluginResponse[]

  sourceHealth?: {
    enabled: boolean
  }
}

function getInfoRuntime(nodelink: ApiNodelinkServer): InfoRouteRuntime {
  return nodelink as InfoRouteRuntime
}

function getParsedSemver(): SemverInfo {
  const version = getVersion('object')

  if (version && typeof version !== 'string') {
    return version
  }

  return {
    major: 0,
    minor: 0,
    patch: 0,
    prerelease: [],
    build: []
  }
}

function getEnabledFilterNames(
  enabledFilters: InfoFilterFlags | undefined
): string[] {
  if (!enabledFilters) {
    return []
  }

  return Object.keys(enabledFilters).filter(
    (filterName) => enabledFilters[filterName] === true
  )
}

async function getSourceManagers(
  nodelink: InfoRouteRuntime
): Promise<string[]> {
  if (nodelink.workerManager || nodelink.sourceWorkerManager) {
    return nodelink.getSourcesFromWorker()
  }

  if (!nodelink.sources) {
    return []
  }

  return Array.from(nodelink.sources.sources.keys())
}

function getPlugins(
  pluginManager: InfoPluginManager | null
): InfoPluginResponse[] {
  if (!pluginManager) {
    return []
  }

  return Array.from(pluginManager.loadedPlugins.values()).map((plugin) => ({
    name: plugin.name,
    version: plugin.meta?.version ?? '0.0.0',
    author: plugin.meta?.author ?? null,
    path: plugin.path || null
  }))
}

async function buildInfoResponse(
  nodelink: InfoRouteRuntime
): Promise<InfoResponse> {
  return {
    version: {
      semver: nodelink.version,
      ...getParsedSemver()
    },
    buildTime: nodelink.gitInfo.commitTime,
    git: nodelink.gitInfo,
    node: process.version,
    voice: {
      name: '@performanc/voice',
      version:
        getDependencyVersion('@performanc/voice') !== 'unknown'
          ? getDependencyVersion('@performanc/voice')
          : 'github:PerformanC/voice'
    },
    isNodelink: true,
    sourceManagers: await getSourceManagers(nodelink),
    filters: getEnabledFilterNames(nodelink.options.playback.filters?.enabled),
    plugins: getPlugins(nodelink.pluginManager),
    sourceHealth: {
      enabled: Boolean(nodelink.sourceHealthManager?.isEnabled)
    }
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  sendResponse: ApiSendResponse
): Promise<void> {
  const runtime = getInfoRuntime(nodelink)
  const response = await buildInfoResponse(runtime)
  sendResponse(req, res, response, 200)
}

const infoRoute: ApiRouteModule = {
  handler
}

export default infoRoute
