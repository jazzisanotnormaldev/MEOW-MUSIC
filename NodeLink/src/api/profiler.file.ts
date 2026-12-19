import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule,
  ApiSendResponse
} from '../typings/api/api.types.ts'
import { isLoopbackRequest } from '../utils/clientAddress.ts'
import { sendErrorResponse, sendResponse } from '../utils.ts'

interface JsonRecord {
  [key: string]:
    | JsonRecord
    | JsonRecord[]
    | string
    | number
    | boolean
    | null
    | undefined
}

interface ProfilerEndpointConfig {
  patchEnabled: boolean

  allowExternalPatch: boolean

  code: string
}

interface FileSnippetLine {
  number: number

  text: string
}

interface ProfilerFileBodyInput {
  code?: string
}

interface ProfilerFileResponse {
  path: string

  line: number

  start: number

  end: number

  totalLines: number

  snippet: FileSnippetLine[]
}

function isObjectRecord(value: ApiRequest['body']): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getEndpointConfig(
  nodelink: ApiNodelinkServer
): ProfilerEndpointConfig {
  const endpoint = nodelink.options.cluster?.endpoint
  const code =
    typeof endpoint?.code === 'string' && endpoint.code.length > 0
      ? endpoint.code
      : ''

  return {
    patchEnabled: endpoint?.patchEnabled === true,
    allowExternalPatch: endpoint?.allowExternalPatch === true,
    code
  }
}

function parsePositiveLine(value: string | null, fallback = 1): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback
  }

  return Math.floor(parsed)
}

function getSuppliedCode(req: ApiRequest, parsedUrl: URL): string | null {
  const queryCode = parsedUrl.searchParams.get('code')
  if (typeof queryCode === 'string' && queryCode.length > 0) {
    return queryCode
  }

  if (isObjectRecord(req.body)) {
    const bodyCode = (req.body as ProfilerFileBodyInput).code
    if (typeof bodyCode === 'string' && bodyCode.length > 0) {
      return bodyCode
    }
  }

  return null
}

export async function resolveWorkspacePath(
  rawPath: string,
  cwd = process.cwd()
): Promise<string | null> {
  let parsedPath: string
  try {
    parsedPath = rawPath.startsWith('file://')
      ? fileURLToPath(rawPath)
      : rawPath
  } catch {
    return null
  }

  const absolutePath = path.resolve(cwd, parsedPath)
  const lexicalRelativePath = path.relative(cwd, absolutePath)
  if (
    lexicalRelativePath === '..' ||
    lexicalRelativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(lexicalRelativePath)
  ) {
    return null
  }

  let realCwd: string
  try {
    realCwd = await fsPromises.realpath(cwd)
  } catch {
    return null
  }

  let realPath: string
  try {
    realPath = await fsPromises.realpath(absolutePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return absolutePath
    }

    return null
  }

  const realRelativePath = path.relative(realCwd, realPath)
  if (
    realRelativePath === '..' ||
    realRelativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(realRelativePath)
  ) {
    return null
  }

  const normalizedRel = realRelativePath.replace(/\\/g, '/')
  const isAllowedDir =
    normalizedRel.startsWith('src/') || normalizedRel.startsWith('dist/')
  if (!isAllowedDir) {
    return null
  }

  const basename = path.basename(realPath).toLowerCase()
  if (
    basename.includes('config') ||
    basename.startsWith('.env') ||
    basename.endsWith('.env')
  ) {
    return null
  }

  return realPath
}

function getPathCandidates(absolutePath: string): string[] {
  const candidates = [absolutePath]

  if (
    absolutePath.includes(`${path.sep}dist${path.sep}`) &&
    absolutePath.endsWith('.js')
  ) {
    candidates.push(
      absolutePath
        .replace(`${path.sep}dist${path.sep}`, `${path.sep}src${path.sep}`)
        .replace(/\.js$/i, '.ts')
    )
  }

  return candidates
}

async function resolveReadablePath(candidates: string[]): Promise<string> {
  for (const candidate of candidates) {
    try {
      await fsPromises.access(candidate)
      return candidate
    } catch {}
  }

  return candidates[0] ?? process.cwd()
}

async function buildSnippetResponse(
  resolvedPath: string,
  line: number,
  context: number
): Promise<ProfilerFileResponse> {
  const content = await fsPromises.readFile(resolvedPath, 'utf8')
  const lines = content.split('\n')
  const start = Math.max(1, line - context)
  const end = Math.min(lines.length, line + context)
  const snippet: FileSnippetLine[] = []

  for (let index = start; index <= end; index++) {
    snippet.push({
      number: index,
      text: lines[index - 1] ?? ''
    })
  }

  return {
    path: resolvedPath,
    line,
    start,
    end,
    totalLines: lines.length,
    snippet
  }
}

async function handler(
  nodelink: ApiNodelinkServer,
  req: ApiRequest,
  res: ApiResponse,
  _sendResponse: ApiSendResponse,
  parsedUrl: URL
): Promise<void> {
  const endpointConfig = getEndpointConfig(nodelink)
  if (!endpointConfig.patchEnabled) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Profiler endpoint is disabled.',
      parsedUrl.pathname
    )
    return
  }

  const isLocal = isLoopbackRequest(req.socket?.remoteAddress, req.headers)
  if (!endpointConfig.allowExternalPatch && !isLocal) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'External access to profiler file endpoint is blocked.',
      parsedUrl.pathname
    )
    return
  }

  const serverPassword = nodelink.options.server.password
  const authHeader = req.headers?.authorization
  const isServerAuth =
    authHeader === serverPassword || authHeader === `Bearer ${serverPassword}`

  const code = getSuppliedCode(req, parsedUrl)
  const isCodeAuth =
    typeof endpointConfig.code === 'string' &&
    endpointConfig.code.length > 0 &&
    typeof code === 'string' &&
    code.length > 0 &&
    code === endpointConfig.code

  if (!isServerAuth && !isCodeAuth) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Invalid or missing profiler code.',
      parsedUrl.pathname
    )
    return
  }

  const rawPath = parsedUrl.searchParams.get('path')
  if (!rawPath) {
    sendErrorResponse(
      req,
      res,
      400,
      'Bad Request',
      'Missing path query parameter.',
      parsedUrl.pathname
    )
    return
  }

  const absolutePath = await resolveWorkspacePath(rawPath)
  if (absolutePath === null) {
    sendErrorResponse(
      req,
      res,
      403,
      'Forbidden',
      'Path is outside the project root.',
      parsedUrl.pathname
    )
    return
  }

  const line = parsePositiveLine(parsedUrl.searchParams.get('line'), 1)
  const context = Math.min(
    60,
    Math.max(3, parsePositiveLine(parsedUrl.searchParams.get('context'), 8))
  )

  try {
    const resolvedPath = await resolveReadablePath(
      getPathCandidates(absolutePath)
    )
    const safePath = await resolveWorkspacePath(resolvedPath)
    if (safePath === null) {
      sendErrorResponse(
        req,
        res,
        403,
        'Forbidden',
        'Path is outside the project root.',
        parsedUrl.pathname
      )
      return
    }

    sendResponse(
      req,
      res,
      await buildSnippetResponse(safePath, line, context),
      200
    )
  } catch (error) {
    sendErrorResponse(
      req,
      res,
      404,
      'Not Found',
      `Could not read file: ${error instanceof Error ? error.message : String(error)}`,
      parsedUrl.pathname
    )
  }
}

const profilerFileRoute: ApiRouteModule = {
  handler,
  methods: ['GET']
}

export default profilerFileRoute
