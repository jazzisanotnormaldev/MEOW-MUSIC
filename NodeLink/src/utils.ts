import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { addAbortSignal, type Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { URL } from 'node:url'
import util from 'node:util'
import zlib from 'node:zlib'

import packageJson from '../package.json' with { type: 'json' }
import {
  DEFAULT_MAX_REDIRECTS,
  DISCORD_ID_REGEX,
  REDIRECT_STATUS_CODES,
  SEMVER_PATTERN
} from './constants.ts'
import type CredentialManager from './managers/credentialManager.ts'
import type {
  ApiHttpMethod,
  ApiRequest,
  ApiResponse
} from './typings/api/api.types.ts'
import type { ClientInfo } from './typings/shared.types.ts'
import type {
  BestMatchCandidate,
  BestMatchOptions,
  BestMatchTrackInfo,
  EncodedTrackPayload,
  GitInfo,
  HttpProxyConfig,
  HttpRequestHeaders,
  HttpRequestOptions,
  HttpRequestResult,
  HttpResponseHeaders,
  LoggingConfig,
  NodelinkRuntime,
  SemverInfo,
  ServerStatsPayload,
  SponsorBlockSegment,
  TrackEncodeInput,
  VoiceConnectionStats
} from './typings/utils.types.ts'
import { defaultSanitizer, LogSanitizer } from './utils/sanitizer.ts'

declare const __BUILD_GIT_INFO__: GitInfo | undefined

const runtime = globalThis as typeof globalThis & { nodelink?: NodelinkRuntime }

const hasZstd = Boolean(zlib.createZstdDecompress)
const DEFAULT_MAX_RESPONSE_BODY_BYTES = 32 * 1024 * 1024

type ProxyAgentConstructor = new (options: {
  getProxyForUrl: () => string
}) => http.Agent | https.Agent

let ProxyAgent: ProxyAgentConstructor | null = null
let proxyAgentInitAttempted = false

const getProxyAgent = async (): Promise<ProxyAgentConstructor | null> => {
  if (proxyAgentInitAttempted) return ProxyAgent

  proxyAgentInitAttempted = true
  try {
    const mod = await import('proxy-agent')
    const candidate =
      (mod as { ProxyAgent?: unknown; default?: unknown }).ProxyAgent ||
      (mod as { default?: { ProxyAgent?: unknown } }).default?.ProxyAgent ||
      (mod as { default?: unknown }).default

    ProxyAgent =
      candidate instanceof Function
        ? (candidate as ProxyAgentConstructor)
        : null
  } catch {
    ProxyAgent = null
  }
  return ProxyAgent
}

const hasExplicitPort = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl)
    if (url.port.length > 0) return true
    return (rawUrl.match(/:(\d+)(?:\/|$)/)?.[1]?.length ?? 0) > 0
  } catch {
    return false
  }
}

const shouldUseReverseProxy = (proxy?: HttpProxyConfig): boolean => {
  if (!proxy) return false
  if (proxy.type === 'reverse') return true

  return (
    proxy.type === undefined &&
    !!proxy.url &&
    !proxy.username &&
    !proxy.password &&
    !hasExplicitPort(proxy.url)
  )
}

const logLevels = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
} as const

type LogLevelName = keyof typeof logLevels

let loggingConfig: LoggingConfig = {}
let currentLogLevel: (typeof logLevels)[LogLevelName] = logLevels.info
const logSanitizer: LogSanitizer = defaultSanitizer
let logStream: fs.WriteStream | null = null
let gitInfoCache: GitInfo | null = null
let currentLogFile: string | null = null
let logRotationInterval: NodeJS.Timeout | null = null
let logCleanupInterval: NodeJS.Timeout | null = null

function getLogFileName(): string {
  const now = new Date()
  const rotation = loggingConfig.file?.rotation || 'session'

  if (rotation === 'hourly') {
    const date = now.toISOString().slice(0, 13).replace(/[:.]/g, '-')
    return `nodelink-${date}.log`
  }

  if (rotation === 'daily') {
    const date = now.toISOString().slice(0, 10)
    return `nodelink-${date}.log`
  }

  const timestamp = now.toISOString().replace(/[:.]/g, '-')
  const randomId = crypto.randomBytes(4).toString('hex')
  return `nodelink-${timestamp}-${randomId}.log`
}

async function cleanOldLogs(): Promise<void> {
  if (!loggingConfig.file?.enabled) return

  const logDir = loggingConfig.file.path || 'logs'
  const ttlDays = loggingConfig.file.ttlDays || 7
  const ttlMs = ttlDays * 24 * 60 * 60 * 1000
  const now = Date.now()

  try {
    const fsPromises = await import('node:fs/promises')
    try {
      await fsPromises.access(logDir)
    } catch {
      return
    }

    const files = await fsPromises.readdir(logDir)
    let cleanedCount = 0

    for (const file of files) {
      if (!file.startsWith('nodelink-') || !file.endsWith('.log')) continue

      const filePath = path.join(logDir, file)
      const stats = await fsPromises.stat(filePath)
      const fileAge = now - stats.mtimeMs

      if (fileAge > ttlMs) {
        await fsPromises.unlink(filePath)
        cleanedCount++
      }
    }

    if (cleanedCount > 0) {
      console.log(
        `[${new Date().toISOString().slice(11, 23)}] \x1b[1m\x1b[3;42m[INFO] >\x1b[0m: Logs > Cleaned ${cleanedCount} old log files`
      )
    }
  } catch (error) {
    console.error(
      `[${new Date().toISOString().slice(11, 23)}] \x1b[1m\x1b[3;41m[ERROR] >\x1b[0m: Logs > Failed to clean old logs: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function rotateLogFile(): void {
  if (!loggingConfig.file?.enabled) return

  const logDir = loggingConfig.file.path || 'logs'
  const newLogFileName = getLogFileName()
  const newLogFilePath = path.join(logDir, newLogFileName)

  if (currentLogFile === newLogFilePath) return

  if (logStream) {
    logStream.end()
    logStream = null
  }

  fs.mkdirSync(logDir, { recursive: true })

  currentLogFile = newLogFilePath
  logStream = fs.createWriteStream(currentLogFile, { flags: 'a' })

  const gitInfo = getGitInfo()
  const version = getVersion()
  const initialInfo = `\n--- NodeLink Log ---\nTimestamp: ${new Date().toISOString()}\nVersion: ${version}\nGit Branch: ${gitInfo.branch}\nGit Commit: ${gitInfo.commit}\nOS: ${os.platform()} ${os.release()}\nNode.js: ${process.version}\n--------------------\n`
  logStream.write(initialInfo)
}

function initFileLogger(): void {
  if (!loggingConfig.file?.enabled) return

  rotateLogFile()

  const rotation = loggingConfig.file?.rotation || 'session'

  if (rotation === 'hourly') {
    logRotationInterval = setInterval(rotateLogFile, 60 * 60 * 1000)
    logRotationInterval.unref?.()
  } else if (rotation === 'daily') {
    logRotationInterval = setInterval(rotateLogFile, 24 * 60 * 60 * 1000)
    logRotationInterval.unref?.()
  }

  cleanOldLogs()

  logCleanupInterval = setInterval(cleanOldLogs, 60 * 60 * 1000)
  logCleanupInterval.unref?.()
}

function initLogger(config: { logging?: LoggingConfig }): void {
  loggingConfig = config.logging || {}
  currentLogLevel = logLevels[loggingConfig.level || 'info']
  if (loggingConfig.redaction) {
    logSanitizer.updateOptions(loggingConfig.redaction)
  }
  initFileLogger()
}

let stdoutPendingBytes = 0
process.stdout.on('drain', () => {
  stdoutPendingBytes = 0
})

function writeConsoleLine(line: string): void {
  const trimmed = line.length > 8192 ? line.slice(0, 8192) : line
  if (stdoutPendingBytes > 8192) return
  stdoutPendingBytes += Buffer.byteLength(trimmed) + 1
  process.stdout.write(`${trimmed}\n`)
}

function logger(level: string, ...args: unknown[]): void {
  const effectiveLevel =
    level === 'sources' || level === 'started' || level === 'network'
      ? 'info'
      : level
  const levelIndex = logLevels[effectiveLevel as LogLevelName]

  if (levelIndex === undefined || levelIndex < currentLogLevel) return

  const category = args.length > 1 ? args[0] : ''

  if (level === 'debug') {
    const debugConfig = loggingConfig.debug || {}
    const categoryKey =
      typeof category === 'string' ? category.toLowerCase() : category
    const categoryEnabled =
      debugConfig[category as string] ??
      (categoryKey ? debugConfig[categoryKey as string] : undefined)

    if (debugConfig.all) {
      if (categoryEnabled === false) return
    } else if (!categoryEnabled) {
      return
    }
  }

  const levels = {
    info: { label: 'INFO', color: '\x1b[1m\x1b[3;42m' },
    warn: { label: 'WARN', color: '\x1b[1m\x1b[3;43m' },
    error: { label: 'ERROR', color: '\x1b[1m\x1b[3;41m' },
    debug: { label: 'DEBUG', color: '\x1b[1m\x1b[3;45m' },
    sources: { label: 'SOURCES', color: '\x1b[1m\x1b[3;46m' },
    started: { label: 'STARTED', color: '\x1b[1m\x1b[3;44m' },
    network: { label: 'NETWORK', color: '\x1b[1m\x1b[3;44m' }
  } as const

  const resetColor = '\x1b[0m'
  const time = new Date().toISOString().slice(11, 23)
  const lvl = levels[level as keyof typeof levels] || {
    label: level.toUpperCase(),
    color: ''
  }
  const formattedCategory = category ? `: ${category} >` : ''

  const messageArgs = args.length > 1 ? args.slice(1) : args
  const formattedArgs = messageArgs.map((arg) => {
    if (arg instanceof Error) {
      return `${arg.stack || arg.message}`
    }
    if (typeof arg === 'object' && arg !== null) {
      return util.inspect(arg, { depth: null, colors: false })
    }
    return arg
  })

  const rawMsg = util.format(...formattedArgs)
  const isRedactionActive =
    loggingConfig.redaction?.enabled !== false &&
    loggingConfig.redaction?.mode !== 'off'

  const consoleMsg = isRedactionActive ? logSanitizer.sanitize(rawMsg) : rawMsg
  const consoleOutput = `[${time}] ${lvl.color}[${lvl.label}] >${resetColor}${formattedCategory} ${consoleMsg}`
  writeConsoleLine(consoleOutput)

  if (logStream) {
    const fileMsg =
      !isRedactionActive && loggingConfig.file?.redactSensitive !== false
        ? logSanitizer.sanitize(rawMsg)
        : consoleMsg
    const fileOutput = `[${new Date().toISOString()}] [${lvl.label}] ${formattedCategory} ${fileMsg}\n`
    logStream.write(fileOutput)
  }
}

const verifyDiscordID = (id: string | number): boolean =>
  DISCORD_ID_REGEX.test(String(id))

function validateProperty<T>(
  value: T,
  path: string,
  expected: string,
  validator: (value: T) => boolean
): void {
  const received =
    value === undefined
      ? 'undefined'
      : value === null
        ? 'null'
        : `${JSON.stringify(value)} (${typeof value})`

  if (value === undefined || value === null) {
    throw new Error(
      `Configuration error:\n` +
        `- Property: ${path}\n` +
        `- Received: ${received}\n` +
        `- Problem: missing required value\n` +
        `- Expected: ${expected}\n\n` +
        `Please define ${path} in your config.js file.`
    )
  }

  if (!validator(value)) {
    throw new Error(
      `Configuration error:\n` +
        `- Property: ${path}\n` +
        `- Received: ${received}\n` +
        `- Expected: ${expected}`
    )
  }
}

function parseSemver(version: string): SemverInfo | null {
  const match = SEMVER_PATTERN.exec(version)
  if (!match?.groups) return null
  const { major, minor, patch, prerelease, build } = match.groups
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split('.') : [],
    build: build ? build.split('.') : []
  }
}

function getVersion(
  type: 'string' | 'object' = 'string'
): string | SemverInfo | undefined {
  if (type === 'object') {
    return parseSemver(packageJson.version) ?? undefined
  }
  if (type === 'string') {
    return packageJson.version
  }
  return undefined
}

const dependencyVersionCache = new Map<string, string>()

function getDependencyVersion(depName: string): string {
  const cached = dependencyVersionCache.get(depName)
  if (cached) return cached

  let version = ''
  let commit = ''

  try {
    const pkgPath = path.resolve(
      process.cwd(),
      'node_modules',
      depName,
      'package.json'
    )
    if (fs.existsSync(pkgPath)) {
      const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        version?: string
      }
      if (data.version) {
        version = data.version
      }
    }
  } catch {}

  try {
    const lockPath = path.resolve(process.cwd(), 'package-lock.json')
    if (fs.existsSync(lockPath)) {
      const lockData = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
        packages?: Record<string, { resolved?: string }>
      }
      const resolved = lockData.packages?.[`node_modules/${depName}`]?.resolved
      if (resolved?.includes('#')) {
        commit = resolved.split('#')[1]?.slice(0, 7) || ''
      }
    }
  } catch {}

  let result = 'unknown'
  if (version && commit) {
    result = `${version} (${commit})`
  } else if (version) {
    result = version
  } else if (commit) {
    result = commit
  }

  dependencyVersionCache.set(depName, result)
  return result
}

function modifyPayload(nodelink: NodelinkRuntime, data: unknown): unknown {
  if (!data || typeof data !== 'object') return data
  const modifiers = nodelink.extensions?.trackModifiers
  if (!modifiers || modifiers.length === 0) return data

  if (Array.isArray(data)) {
    return data.map((item) => modifyPayload(nodelink, item))
  }

  const modifiedData = { ...data } as Record<string, unknown> & {
    encoded?: unknown
  }

  if ('info' in modifiedData && modifiedData.encoded !== undefined) {
    for (const modifier of modifiers) {
      try {
        modifier(modifiedData as never)
      } catch (e) {
        logger(
          'error',
          'PluginManager',
          `Track modifier error: ${e instanceof Error ? e.message : String(e)}`
        )
      }
    }
  }

  for (const key in modifiedData) {
    if (typeof modifiedData[key] === 'object' && key !== 'info') {
      modifiedData[key] = modifyPayload(nodelink, modifiedData[key])
    }
  }

  return modifiedData
}

function sendResponse(
  req: ApiRequest,
  res: ApiResponse,
  data: unknown,
  status: number,
  trace = false
): void {
  const nodelink = runtime.nodelink
  const corsEnabled = nodelink?.options?.server?.cors === true
  const headers: Record<string, string | number> = {
    ...(corsEnabled
      ? {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods':
            'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
          'Access-Control-Allow-Headers':
            'Authorization, Content-Type, Accept, Origin, User-Agent, Client-Name, User-Id, Session-Id, X-Requested-With, Access-Control-Request-Method, Access-Control-Request-Headers',
          'Access-Control-Max-Age': '86400'
        }
      : {}),
    'Nodelink-Api-Version': '4',
    IamNodelink: 'true'
  }

  if (!data) {
    res.writeHead(status, headers)
    res.end()
    return
  }

  let finalData = nodelink ? modifyPayload(nodelink, data) : data

  if (
    finalData &&
    typeof finalData === 'object' &&
    'trace' in finalData &&
    (finalData as { trace?: unknown }).trace &&
    !trace
  ) {
    const { trace: _trace, ...rest } = finalData as Record<string, unknown>
    finalData = rest
  }

  headers['Content-Type'] = 'application/json'
  const jsonData = JSON.stringify(finalData)
  const buffer = Buffer.from(jsonData)
  const rawEncoding = req.headers['accept-encoding']
  const encoding = Array.isArray(rawEncoding)
    ? rawEncoding.join(',')
    : rawEncoding || ''

  const compressions = [
    { type: 'br', method: zlib.brotliCompress },
    { type: 'gzip', method: zlib.gzip },
    { type: 'deflate', method: zlib.deflate }
  ]
  if (hasZstd) {
    compressions.unshift({ type: 'zstd', method: zlib.zstdCompress })
  }

  for (const { type, method } of compressions) {
    if (encoding.includes(type)) {
      headers['Content-Encoding'] = type
      method(buffer, (err, result) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Compression failed' }))
          return
        }
        headers['Content-Length'] = result.byteLength
        res.writeHead(status, headers)
        res.end(result)
      })
      return
    }
  }

  headers['Content-Length'] = buffer.byteLength
  res.writeHead(status, headers)
  res.end(buffer)
}

function getGitInfo(): GitInfo {

  const buildInfo =
    typeof __BUILD_GIT_INFO__ !== 'undefined' ? __BUILD_GIT_INFO__ : undefined
  if (buildInfo) {
    return buildInfo
  }

  if (gitInfoCache) return gitInfoCache

  const envCommit = (
    process.env.GIT_COMMIT || process.env.NODELINK_GIT_COMMIT
  )?.trim()
  if (envCommit) {
    const branch =
      (process.env.GIT_BRANCH || process.env.NODELINK_GIT_BRANCH)?.trim() ||
      'unknown'
    const rawTime =
      process.env.GIT_COMMIT_TIME ||
      process.env.BUILD_TIME ||
      process.env.NODELINK_BUILD_TIME
    const parsedTime = rawTime ? Number.parseInt(rawTime.trim(), 10) : 0
    const commitTime =
      Number.isFinite(parsedTime) && parsedTime > 0
        ? parsedTime < 1e12
          ? parsedTime * 1000
          : parsedTime
        : Date.now()

    gitInfoCache = {
      branch,
      commit: envCommit.length > 7 ? envCommit.slice(0, 7) : envCommit,
      commitTime
    }
    return gitInfoCache
  }

  try {
    const output = execSync('git log -1 --format=%D%n%h%n%ct', {
      encoding: 'utf8'
    }).trim()
    const lines = output.split('\n')
    const refsLine = lines[0] || ''
    const commit = (lines[1] || 'unknown').trim()
    const commitTime = Number.parseInt((lines[2] || '0').trim(), 10) * 1000

    let branch = 'unknown'
    const headMatch = refsLine.match(/HEAD -> ([^,]+)/)
    if (headMatch) {
      branch = headMatch[1]?.trim() ?? 'unknown'
    } else {
      try {
        branch = execSync('git rev-parse --abbrev-ref HEAD', {
          encoding: 'utf8'
        }).trim()
      } catch {}
    }

    gitInfoCache = {
      branch,
      commit,
      commitTime
    }
    return gitInfoCache
  } catch (error) {
    logger(
      'warn',
      'Git',
      'Unable to retrieve git information. %s',
      error instanceof Error ? error.message : String(error)
    )
    gitInfoCache = {
      branch: 'unknown',
      commit: 'unknown',
      commitTime: -1
    }
    return gitInfoCache
  }
}

const cpuSample = {
  time: process.hrtime.bigint(),
  usage: process.cpuUsage(),
  load: 0
}

function getProcessCpuLoad(): number {
  const now = process.hrtime.bigint()
  const elapsed = now - cpuSample.time
  if (elapsed >= 1_000_000_000n) {
    const usage = process.cpuUsage()
    const used =
      usage.user - cpuSample.usage.user + (usage.system - cpuSample.usage.system)
    cpuSample.load = (used * 1000) / Number(elapsed)
    cpuSample.usage = usage
    cpuSample.time = now
  }
  return cpuSample.load
}

function getStats(nodelink: NodelinkRuntime): ServerStatsPayload {
  let players = 0
  let playingPlayers = 0
  let aggregatedNodelinkLoad = getProcessCpuLoad()
  const memory = {
    free: os.freemem(),
    used: 0,
    allocated: 0,
    reservable: os.totalmem()
  }

  if (nodelink.workerManager) {
    for (const stats of nodelink.workerManager.workerStats.values()) {
      players += stats.players || 0
      playingPlayers += stats.playingPlayers || 0
      if (stats.memory) {
        memory.used += stats.memory.used || 0
        memory.allocated += stats.memory.allocated || 0
      }
      if (stats.cpu) {
        aggregatedNodelinkLoad += stats.cpu.nodelinkLoad || 0
      }
    }
    const primaryMem = process.memoryUsage()
    memory.used += primaryMem.heapUsed
    memory.allocated += primaryMem.heapTotal
  } else {
    players = nodelink.statistics.players
    playingPlayers = nodelink.statistics.playingPlayers
    const mem = process.memoryUsage()
    memory.used = mem.heapUsed
    memory.allocated = mem.heapTotal
  }

  let frameStats: ServerStatsPayload['frameStats'] = null
  if (players > 0) {
    frameStats = { sent: 0, nulled: 0, deficit: 0, expected: 0 }
    if (nodelink.workerManager) {
      for (const workerStats of nodelink.workerManager.workerStats.values()) {
        if (workerStats.frameStats) {
          frameStats.sent += workerStats.frameStats.sent || 0
          frameStats.nulled += workerStats.frameStats.nulled || 0
          frameStats.expected += workerStats.frameStats.expected || 0
        }
      }
      frameStats.deficit = Math.max(0, frameStats.expected - frameStats.sent)
    } else {
      for (const session of nodelink.sessions.values()) {
        for (const player of session.players.players.values()) {
          if (!player.connection) continue
          const stats = (
            player.connection as unknown as {
              statistics?: VoiceConnectionStats
            }
          ).statistics
          if (!stats) continue
          const sent = stats.packetsSent || 0
          const nulled = stats.packetsLost || 0
          const expectedFrames = stats.packetsExpected || 0
          frameStats.sent += sent
          frameStats.nulled += nulled
          frameStats.expected += expectedFrames
        }
      }
      frameStats.deficit = Math.max(0, frameStats.expected - frameStats.sent)
    }
  }

  const uptime = Math.floor(process.uptime() * 1000)
  const cores = os.cpus().length
  const load = os.loadavg()[0] ?? 0
  const cpu = {
    cores,
    systemLoad: load,
    nodelinkLoad: aggregatedNodelinkLoad / Math.max(1, cores)
  }

  if (nodelink.routePlanner && nodelink.statsManager) {
    const availableIps = nodelink.routePlanner.ipBlocks?.length || 0
    const bannedIps = nodelink.routePlanner.bannedIps?.size || 0
    nodelink.statsManager.setRoutePlannerIps?.(availableIps, bannedIps)
  }

  return {
    players,
    playingPlayers,
    uptime,
    memory,
    cpu,
    frameStats
  }
}

function verifyMethod(
  parsedUrl: URL,
  req: ApiRequest,
  res: ApiResponse,
  expected: ApiHttpMethod | ApiHttpMethod[] | string | string[],
  clientAddress: string,
  trace = false
): boolean {
  const methods = Array.isArray(expected) ? expected : [expected]
  if (!req.method || !methods.includes(req.method)) {
    logger(
      'warn',
      'Server',
      `Method not allowed: ${req.method} ${parsedUrl.pathname} from ${clientAddress}`
    )
    sendResponse(
      req,
      res,
      {
        timestamp: Date.now(),
        status: 405,
        error: 'Method Not Allowed',
        message: `Method must be one of ${methods.join(', ')}`,
        path: parsedUrl.pathname,
        trace: new Error().stack
      },
      405,
      trace
    )
    return false
  }
  return true
}

function decodeTrack(encoded: string): EncodedTrackPayload {
  if (!encoded) throw new Error('Decode Error: Input string is null or empty')

  const buffer = Buffer.from(encoded, 'base64')
  let position = 0
  let step = 'init'

  const ensure = (n: number): void => {
    if (position + n > buffer.length)
      throw new Error(`Unexpected end of buffer (need ${n} bytes)`)
  }

  const readModifiedUTF8From = (
    buf: Buffer,
    pRef: { value: number }
  ): string => {
    if (pRef.value + 2 > buf.length)
      throw new Error('Unexpected end of buffer (need 2 bytes)')
    const utflen = buf.readUInt16BE(pRef.value)
    pRef.value += 2
    if (pRef.value + utflen > buf.length)
      throw new Error(`Unexpected end of buffer (need ${utflen} bytes)`)

    const end = pRef.value + utflen
    const chars: string[] = []
    let i = pRef.value

    while (i < end) {
      const c = buf[i]
      if (c === undefined) throw new Error('Malformed utf')

      if (c < 0x80) {
        i += 1
        chars.push(String.fromCharCode(c))
        continue
      }

      if ((c & 0xe0) === 0xc0) {
        if (i + 1 >= end) throw new Error('Malformed utf')
        const c2 = buf[i + 1]
        if (c2 === undefined) throw new Error('Malformed utf')
        if ((c2 & 0xc0) !== 0x80) throw new Error('Malformed utf')
        const ch = ((c & 0x1f) << 6) | (c2 & 0x3f)
        i += 2
        chars.push(String.fromCharCode(ch))
        continue
      }

      if ((c & 0xf0) === 0xe0) {
        if (i + 2 >= end) throw new Error('Malformed utf')
        const c2 = buf[i + 1]
        const c3 = buf[i + 2]
        if (c2 === undefined || c3 === undefined)
          throw new Error('Malformed utf')
        if ((c2 & 0xc0) !== 0x80 || (c3 & 0xc0) !== 0x80)
          throw new Error('Malformed utf')
        const ch = ((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f)
        i += 3
        chars.push(String.fromCharCode(ch))
        continue
      }

      throw new Error('Malformed utf')
    }

    pRef.value = end
    return chars.join('')
  }

  const readNullableTextFrom = (
    buf: Buffer,
    pRef: { value: number }
  ): string | null => {
    if (pRef.value + 1 > buf.length)
      throw new Error('Unexpected end of buffer (need 1 byte)')
    const present = buf[pRef.value++] !== 0
    return present ? readModifiedUTF8From(buf, pRef) : null
  }

  const decodeDetailsAsList = (detailsBuf: Buffer): Array<string | null> => {
    let p = 0
    const ensure2 = (n: number): void => {
      if (p + n > detailsBuf.length)
        throw new Error('Unexpected end of details')
    }

    const readUTF2 = (): string => {
      ensure2(2)
      const utflen = detailsBuf.readUInt16BE(p)
      p += 2
      ensure2(utflen)

      const end = p + utflen
      const chars: string[] = []
      let i = p

      while (i < end) {
        const c = detailsBuf[i]
        if (c === undefined) throw new Error('Malformed utf')

        if (c < 0x80) {
          i += 1
          chars.push(String.fromCharCode(c))
          continue
        }

        if ((c & 0xe0) === 0xc0) {
          if (i + 1 >= end) throw new Error('Malformed utf')
          const c2 = detailsBuf[i + 1]
          if (c2 === undefined) throw new Error('Malformed utf')
          if ((c2 & 0xc0) !== 0x80) throw new Error('Malformed utf')
          const ch = ((c & 0x1f) << 6) | (c2 & 0x3f)
          i += 2
          chars.push(String.fromCharCode(ch))
          continue
        }

        if ((c & 0xf0) === 0xe0) {
          if (i + 2 >= end) throw new Error('Malformed utf')
          const c2 = detailsBuf[i + 1]
          const c3 = detailsBuf[i + 2]
          if (c2 === undefined || c3 === undefined)
            throw new Error('Malformed utf')
          if ((c2 & 0xc0) !== 0x80 || (c3 & 0xc0) !== 0x80)
            throw new Error('Malformed utf')
          const ch = ((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f)
          i += 3
          chars.push(String.fromCharCode(ch))
          continue
        }

        throw new Error('Malformed utf')
      }

      p = end
      return chars.join('')
    }

    const readNullable2 = (): string | null => {
      ensure2(1)
      const present = detailsBuf[p++] !== 0
      return present ? readUTF2() : null
    }

    const out: Array<string | null> = []
    while (p < detailsBuf.length) out.push(readNullable2())
    while (out.length && out[out.length - 1] === null) out.pop()
    return out
  }

  const tryParseLegacySeekableTrailer = (buf: Buffer): boolean => {
    let p = 0
    try {
      if (buf.length < 1) return false
      const present = buf[p++] !== 0
      if (!present) return false
      const pRef = { value: p }
      const s = readModifiedUTF8From(buf, pRef)
      if (pRef.value !== buf.length) return false
      return s === 'NLK:seekableY' || s === 'NLK:seekableN'
    } catch {
      return false
    }
  }

  try {
    step = 'messageHeader'
    ensure(4)
    const header = buffer.readInt32BE(position)
    position += 4

    const flags = (header >>> 30) & 0x3
    const messageSize = header & 0x3fffffff
    if (messageSize === 0) throw new Error('message size: 0')

    step = 'messageBody'
    ensure(messageSize)
    let messageBuf = buffer.subarray(position, position + messageSize)
    position += messageSize

    const tailTryMax = Math.min(messageBuf.length, 512)
    for (let cut = 1; cut <= tailTryMax; cut++) {
      const tail = messageBuf.subarray(messageBuf.length - cut)
      if (tryParseLegacySeekableTrailer(tail)) {
        messageBuf = messageBuf.subarray(0, messageBuf.length - cut)
        break
      }
    }

    step = 'payload'
    const pRef = { value: 0 }

    if (pRef.value + 1 > messageBuf.length)
      throw new Error('Unexpected end of message (need 1 byte)')
    const versionByte = messageBuf[pRef.value++]
    if (versionByte === undefined)
      throw new Error('Unexpected end of message (need 1 byte)')
    const version = versionByte & 0xff

    const title = readModifiedUTF8From(messageBuf, pRef)
    const author = readModifiedUTF8From(messageBuf, pRef)

    if (pRef.value + 8 > messageBuf.length)
      throw new Error('Unexpected end of message (need 8 bytes)')
    const length = Number(messageBuf.readBigInt64BE(pRef.value))
    pRef.value += 8

    const identifier = readModifiedUTF8From(messageBuf, pRef)

    if (pRef.value + 1 > messageBuf.length)
      throw new Error('Unexpected end of message (need 1 byte)')
    const isStream = messageBuf[pRef.value++] !== 0

    const uri = version >= 2 ? readNullableTextFrom(messageBuf, pRef) : null
    const artworkUrl =
      version >= 3 ? readNullableTextFrom(messageBuf, pRef) : null
    const isrc = version >= 3 ? readNullableTextFrom(messageBuf, pRef) : null

    const sourceName = readModifiedUTF8From(messageBuf, pRef)

    const positionOffset = messageBuf.length - 8
    const detailsBuf = messageBuf.subarray(pRef.value, positionOffset)
    const trackPosition = Number(messageBuf.readBigInt64BE(positionOffset))

    let details: Array<string | null> = []
    if (detailsBuf.length > 0) {
      try {
        details = decodeDetailsAsList(detailsBuf)
      } catch {
        details = []
      }
    }

    return {
      encoded,
      info: {
        title,
        author,
        length,
        identifier,
        isSeekable: !isStream,
        isStream,
        uri,
        artworkUrl,
        isrc,
        sourceName,
        position: trackPosition
      },
      details,
      pluginInfo: {},
      userData: {},
      messageFlags: flags
    }
  } catch (err) {
    throw new Error(
      `Decode Error at [${step}]: ${err instanceof Error ? err.message : String(err)} (Buffer pos: ${position}/${buffer.length})`
    )
  }
}

function encodeTrack(track: TrackEncodeInput): string {
  if (!track || typeof track !== 'object') {
    throw new Error('Encode Error: Input track must be a valid object')
  }

  const encodeModifiedUTF8 = (value: string): Buffer => {
    const str = String(value)
    const bytes: number[] = []

    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i)

      if (ch >= 0x0001 && ch <= 0x007f) {
        bytes.push(ch)
      } else if (ch === 0x0000 || (ch >= 0x0080 && ch <= 0x07ff)) {
        bytes.push(0xc0 | ((ch >> 6) & 0x1f))
        bytes.push(0x80 | (ch & 0x3f))
      } else {
        bytes.push(0xe0 | ((ch >> 12) & 0x0f))
        bytes.push(0x80 | ((ch >> 6) & 0x3f))
        bytes.push(0x80 | (ch & 0x3f))
      }
    }

    if (bytes.length > 65535)
      throw new Error('Encode Error: UTF string too long')

    const lenBuf = Buffer.alloc(2)
    lenBuf.writeUInt16BE(bytes.length)
    return Buffer.concat([lenBuf, Buffer.from(bytes)])
  }

  const chunks: Buffer[] = []
  const push = (b: Buffer): void => {
    chunks.push(b)
  }

  const writeByte = (v: number): void => push(Buffer.from([v & 0xff]))
  const writeLong = (v: number): void => {
    const b = Buffer.alloc(8)
    b.writeBigInt64BE(BigInt(v))
    push(b)
  }
  const writeUTF = (v: string): void => push(encodeModifiedUTF8(v))
  const writeNullableText = (v: string | null | undefined): void => {
    if (v === undefined || v === null) {
      writeByte(0)
    } else {
      writeByte(1)
      writeUTF(String(v))
    }
  }

  const version = track.artworkUrl || track.isrc ? 3 : track.uri ? 2 : 1
  const flags = 1

  writeByte(version)
  writeUTF(track.title)
  writeUTF(track.author)
  writeLong(track.length)
  writeUTF(track.identifier)
  writeByte(track.isStream ? 1 : 0)

  if (version >= 2) writeNullableText(track.uri ?? null)
  if (version >= 3) {
    writeNullableText(track.artworkUrl ?? null)
    writeNullableText(track.isrc ?? null)
  }

  writeUTF(track.sourceName)

  if (Array.isArray(track.details)) {
    for (const detail of track.details) writeNullableText(detail)
  }

  writeLong(track.position ?? 0)

  const messageBuf = Buffer.concat(chunks)
  const header = (messageBuf.length & 0x3fffffff) | ((flags & 0x3) << 30)

  const headerBuf = Buffer.alloc(4)
  headerBuf.writeInt32BE(header)

  return Buffer.concat([headerBuf, messageBuf]).toString('base64')
}

const generateRandomLetters = (length: number): string =>
  Array.from(crypto.randomBytes(length), (b) =>
    String.fromCharCode((b % 52) + (b % 52 < 26 ? 65 : 71))
  ).join('')

function parseClient(agent?: string | null): ClientInfo | null {
  if (typeof agent !== 'string' || !agent.trim()) return null

  const [core = '', metaPart] = agent.trim().split(' ', 2)
  const [name, version] = core.split('/')
  if (!name) return null

  const info: ClientInfo = { name }
  if (version) info.version = version
  if (metaPart?.startsWith('(') && metaPart.endsWith(')')) {
    const meta = metaPart.slice(1, -1)
    if (meta.startsWith('http')) {
      info.url = meta
    } else {
      const [tag, date] = meta.split('/')
      if (tag) info.codename = tag
      if (date) info.releaseDate = date
    }
  }

  return info
}

const httpAgent = new http.Agent({
  keepAlive: true,
  maxFreeSockets: 16,
  maxSockets: Infinity,
  timeout: 60000
})

const httpsAgent = new https.Agent({
  keepAlive: true,
  maxFreeSockets: 16,
  maxSockets: Infinity,
  timeout: 60000
})

const http2FailedHosts = new Set<string>()

setInterval(
  () => {
    if (http2FailedHosts.size > 0) {
      http2FailedHosts.clear()
    }
  },
  6 * 60 * 60 * 1000
).unref()

interface Http2ActiveRequest {
  onSessionError: (error: Error) => void
  onSessionGoaway?: (errorCode: number, lastStreamID: number) => void
}

interface Http2PooledSession {
  session: http2.ClientHttp2Session
  origin: string
  localAddress?: string
  activeStreams: number
  maxConcurrentStreams: number
  closed: boolean
  lastUsed: number
  activeRequests: Set<Http2ActiveRequest>
}

const http2Pool = new Map<string, Http2PooledSession[]>()

const MAX_SESSIONS_PER_ORIGIN = 4

function getHttp2PoolKey(origin: string, localAddress?: string): string {
  return localAddress ? `${origin}|${localAddress}` : origin
}

function removeSessionFromPool(entry: Http2PooledSession): void {
  const key = getHttp2PoolKey(entry.origin, entry.localAddress)
  const list = http2Pool.get(key)
  if (!list) return
  const idx = list.indexOf(entry)
  if (idx !== -1) {
    list.splice(idx, 1)
  }
  if (list.length === 0) {
    http2Pool.delete(key)
  }
}

function closeHttp2Pool(): void {
  for (const list of http2Pool.values()) {
    for (const entry of list) {
      entry.closed = true
      if (!entry.session.closed && !entry.session.destroyed) {
        try {
          entry.session.close()
        } catch {}
      }
    }
  }
  http2Pool.clear()
}

function isProtocolOrAlpnFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { code?: string; message?: string }
  const msg = String(err.message || '').toLowerCase()
  const code = String(err.code || '')
  return (
    (code === 'ERR_HTTP2_ERROR' &&
      (msg.includes('alpn') || msg.includes('protocol'))) ||
    msg.includes('alpn negotiation failed') ||
    msg.includes('handshake failure') ||
    (code === 'ECONNRESET' && msg.includes('alpn'))
  )
}

function isRetryableHttp2Error(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { code?: string; message?: string }
  const msg = String(err.message || '').toLowerCase()
  const code = String(err.code || '')
  return (
    code === 'ERR_HTTP2_GOAWAY_SESSION' ||
    code === 'ERR_HTTP2_INVALID_SESSION' ||
    code === 'ERR_HTTP2_STREAM_CANCEL' ||
    msg.includes('refused_stream') ||
    msg.includes('goaway') ||
    msg.includes('nghttp2_refused_stream')
  )
}

function getOrCreateHttp2Session(
  origin: string,
  localAddress?: string
): Http2PooledSession {
  const key = getHttp2PoolKey(origin, localAddress)
  let list = http2Pool.get(key)
  if (!list) {
    list = []
    http2Pool.set(key, list)
  }

  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i]
    if (!item || item.closed || item.session.closed || item.session.destroyed) {
      list.splice(i, 1)
    }
  }

  for (const item of list) {
    if (
      !item.closed &&
      !item.session.closed &&
      !item.session.destroyed &&
      item.maxConcurrentStreams > 0 &&
      item.activeStreams < item.maxConcurrentStreams
    ) {
      return item
    }
  }

  if (list.length >= MAX_SESSIONS_PER_ORIGIN) {
    let bestEntry: Http2PooledSession | null = null
    for (const item of list) {
      if (!item.closed && !item.session.closed && !item.session.destroyed) {
        if (!bestEntry || item.activeStreams < bestEntry.activeStreams) {
          bestEntry = item
        }
      }
    }
    if (bestEntry) return bestEntry
  }

  const session = http2.connect(origin, {
    localAddress
  } as http2.ClientSessionOptions)

  const activeRequests = new Set<Http2ActiveRequest>()

  const entry: Http2PooledSession = {
    session,
    origin,
    localAddress,
    activeStreams: 0,
    maxConcurrentStreams: 100,
    closed: false,
    lastUsed: Date.now(),
    activeRequests
  }
  list.push(entry)

  session.on('remoteSettings', (settings) => {
    if (
      typeof settings.maxConcurrentStreams === 'number' &&
      settings.maxConcurrentStreams >= 0
    ) {
      entry.maxConcurrentStreams = settings.maxConcurrentStreams
    }
  })

  session.on('goaway', (errorCode, lastStreamID) => {
    entry.closed = true
    removeSessionFromPool(entry)
    for (const req of activeRequests) {
      try {
        req.onSessionGoaway?.(errorCode, lastStreamID)
      } catch {}
    }
    if (entry.activeStreams === 0 && !session.closed && !session.destroyed) {
      try {
        session.close()
      } catch {}
    }
  })

  session.on('close', () => {
    entry.closed = true
    removeSessionFromPool(entry)
    const err = new Error('HTTP/2 session closed')
    for (const req of activeRequests) {
      try {
        req.onSessionError(err)
      } catch {}
    }
    activeRequests.clear()
  })

  session.on('error', (err) => {
    entry.closed = true
    removeSessionFromPool(entry)
    for (const req of activeRequests) {
      try {
        req.onSessionError(err)
      } catch {}
    }
    activeRequests.clear()
  })

  session.setTimeout(60000, () => {
    if (entry.activeStreams === 0 && !session.closed && !session.destroyed) {
      entry.closed = true
      removeSessionFromPool(entry)
      try {
        session.close()
      } catch {}
    }
  })

  return entry
}

const CROSS_ORIGIN_SENSITIVE_HEADERS =
  /^(?:authorization|cookie|proxy-authorization)$/i

function resolveRedirect(
  currentUrl: URL,
  location: string,
  responseStatus: number,
  respHeaders: HttpResponseHeaders,
  options: HttpRequestOptions
): { url: string; options: HttpRequestOptions } {
  const {
    method = 'GET',
    headers: customHeaders = {},
    body,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    _redirectsFollowed = 0,
    shouldFollowRedirect
  } = options

  if (_redirectsFollowed >= maxRedirects) {
    throw new Error(
      `Too many redirects (${maxRedirects}) for ${currentUrl.href}`
    )
  }

  const nextUrl = new URL(location, currentUrl)
  if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
    throw new Error(
      `Unsupported redirect protocol "${nextUrl.protocol}" for ${nextUrl.href}`
    )
  }

  if (currentUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
    throw new Error(
      `Refusing HTTPS to HTTP redirect downgrade from ${currentUrl.href} to ${nextUrl.href}`
    )
  }

  if (shouldFollowRedirect && !shouldFollowRedirect(nextUrl, currentUrl)) {
    throw new Error(`Redirect to ${nextUrl.href} is not allowed`)
  }

  let nextMethod = method
  let nextBody = body
  if (method === 'HEAD') {
    nextMethod = 'HEAD'
    nextBody = undefined
  } else if (
    responseStatus === 303 ||
    ((responseStatus === 301 || responseStatus === 302) &&
      method !== 'GET' &&
      method !== 'HEAD')
  ) {
    nextMethod = 'GET'
    nextBody = undefined
  }

  const isSameOrigin = nextUrl.origin === currentUrl.origin
  const nextHeaders: HttpRequestHeaders = {}
  for (const [key, value] of Object.entries(customHeaders)) {
    if (!isSameOrigin && CROSS_ORIGIN_SENSITIVE_HEADERS.test(key)) {
      continue
    }
    if (value !== undefined) {
      nextHeaders[key] = value
    }
  }

  const setCookie = respHeaders['set-cookie']
  if (isSameOrigin && setCookie) {
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie]
    const existingCookie = String(
      nextHeaders.cookie || nextHeaders.Cookie || ''
    )
    const newCookies = cookies.map((c) => String(c).split(';')[0]).join('; ')
    nextHeaders.cookie = existingCookie
      ? `${existingCookie}; ${newCookies}`
      : newCookies
  }

  return {
    url: nextUrl.href,
    options: {
      ...options,
      _redirectsFollowed: _redirectsFollowed + 1,
      method: nextMethod,
      body: nextBody,
      headers: nextHeaders,
      disableBodyCompression: nextBody
        ? options.disableBodyCompression
        : undefined
    }
  }
}

const gzipAsync = util.promisify(zlib.gzip)

async function parseResponseBody(
  buffer: Buffer,
  header: string | string[] | undefined
): Promise<unknown> {
  const text = buffer.toString('utf8')
  const contentType = Array.isArray(header) ? header[0] : header
  if (!text || !contentType?.toLowerCase().startsWith('application/json')) {
    return text
  }
  if (text.length > 65536) await new Promise((resolve) => setImmediate(resolve))
  try {
    return JSON.parse(text)
  } catch {
    const trimmed = text.trim()
    const newline = trimmed.indexOf('\n')
    if (newline < 0) return text
    try {
      return JSON.parse(trimmed.slice(0, newline))
    } catch {
      return text
    }
  }
}

async function _internalHttp1Request(
  urlString: string,
  options: HttpRequestOptions = {}
): Promise<HttpRequestResult> {
  const {
    method = 'GET',
    headers: customHeaders = {},
    body,
    timeout = Math.max(1, options.timeout ?? 30000),
    streamOnly = false,
    disableBodyCompression = false,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    maxResponseBodyBytes = DEFAULT_MAX_RESPONSE_BODY_BYTES,
    localAddress,
    agent: customAgent,
    signal,
    _redirectsFollowed = 0
  } = options

  signal?.throwIfAborted()
  const actualLocalAddress =
    localAddress ?? runtime.nodelink?.routePlanner?.getIP?.() ?? undefined

  if (_redirectsFollowed > maxRedirects) {
    throw new Error(`Too many redirects (${maxRedirects}) for ${urlString}`)
  }

  const currentUrl = new URL(urlString)
  const isHttps = currentUrl.protocol === 'https:'
  const lib = isHttps ? https : http
  const agent = customAgent || (isHttps ? httpsAgent : httpAgent)

  const acceptEncoding = ['br', 'gzip', 'deflate']
  if (hasZstd) acceptEncoding.unshift('zstd')

  const reqHeaders: Record<string, string | number | string[]> = {
    'Accept-Encoding': acceptEncoding.join(', '),
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    ...customHeaders
  }

  let payloadBuffer: Buffer | null = null
  if (body != null && !['GET', 'HEAD'].includes(method)) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      payloadBuffer = Buffer.from(body)
    } else {
      const isFormUrlEncoded =
        reqHeaders['Content-Type'] === 'application/x-www-form-urlencoded'
      let rawPayload: string

      if (isFormUrlEncoded && typeof body === 'string') {
        rawPayload = body
      } else {
        reqHeaders['Content-Type'] =
          reqHeaders['Content-Type'] || 'application/json'
        rawPayload = typeof body === 'string' ? body : JSON.stringify(body)
      }

      if (disableBodyCompression) {
        payloadBuffer = Buffer.from(rawPayload)
      } else {
        reqHeaders['Content-Encoding'] = 'gzip'
        payloadBuffer = await gzipAsync(rawPayload)
      }
    }
  }

  const reqOptions = {
    method,
    agent,
    timeout,
    hostname: currentUrl.hostname,
    port: currentUrl.port || (isHttps ? 443 : 80),
    path: currentUrl.pathname + currentUrl.search,
    headers: reqHeaders,
    localAddress: actualLocalAddress,
    signal
  }

  return new Promise((resolve, reject) => {
    let req: http.ClientRequest

    const reqErrorHandler = (err: Error) => {
      cleanupReq()
      reject(err)
    }
    const reqTimeoutHandler = () => {
      req.destroy(
        new Error(`Request timed out after ${timeout}ms for ${urlString}`)
      )
    }

    const cleanupReq = () => {
      req.removeListener('error', reqErrorHandler)
      req.removeListener('timeout', reqTimeoutHandler)
      req.removeListener('close', cleanupReq)
    }

    req = lib.request(reqOptions, (res) => {
      const { statusCode, headers: respHeaders } = res
      const responseStatus = statusCode ?? 0
      const locationHeader = respHeaders.location
      const location = Array.isArray(locationHeader)
        ? locationHeader[0]
        : locationHeader

      if (
        REDIRECT_STATUS_CODES.includes(
          responseStatus as (typeof REDIRECT_STATUS_CODES)[number]
        ) &&
        location
      ) {
        res.resume()
        cleanupReq()
        try {
          const redirect = resolveRedirect(
            currentUrl,
            location,
            responseStatus,
            respHeaders,
            options
          )
          resolve(http1makeRequest(redirect.url, redirect.options))
        } catch (err) {
          reject(err)
        }
        return
      }

      const isNoBodyResponse =
        method === 'HEAD' ||
        responseStatus === 204 ||
        responseStatus === 304 ||
        (responseStatus >= 100 && responseStatus < 200)

      if (isNoBodyResponse) {
        if (streamOnly) {
          resolve({
            statusCode,
            headers: respHeaders,
            stream: res,
            finalUrl: urlString
          })
          return
        }

        res.resume()
        cleanupReq()
        resolve({
          statusCode,
          headers: respHeaders,
          body: options.responseType === 'buffer' ? Buffer.alloc(0) : '',
          finalUrl: urlString
        })
        return
      }

      let finalStream: NodeJS.ReadableStream = res
      const encodingHeader = respHeaders['content-encoding']
      const encoding = Array.isArray(encodingHeader)
        ? encodingHeader.join(',')
        : String(encodingHeader || '').toLowerCase()
      if (encoding === 'zstd' && hasZstd) {
        finalStream = res.pipe(zlib.createZstdDecompress())
      } else if (encoding === 'br') {
        finalStream = res.pipe(zlib.createBrotliDecompress())
      } else if (encoding === 'gzip') {
        finalStream = res.pipe(zlib.createGunzip())
      } else if (encoding === 'deflate') {
        finalStream = res.pipe(zlib.createInflate())
      }

      if (signal && finalStream !== res)
        addAbortSignal(signal, finalStream as Readable)

      let cleanupBody: (() => void) | undefined
      const responseErrorHandler = (err: Error) => {
        cleanupBody?.()
        cleanupReq()
        reject(new Error(`Response error for ${urlString}: ${err.message}`))
      }
      const responseCloseHandler = () => {
        res.removeListener('error', responseErrorHandler)
        if (finalStream === res) cleanupBody?.()
        cleanupReq()
      }
      res.on('error', responseErrorHandler)
      res.once('close', responseCloseHandler)
      if (finalStream !== res) {
        const decompressionErrorHandler = (err: Error) => {
          cleanupBody?.()
          cleanupReq()
          reject(
            new Error(`Decompression error for ${urlString}: ${err.message}`)
          )
        }
        finalStream.on('error', decompressionErrorHandler)
        finalStream.once('close', () => {
          finalStream.removeListener('error', decompressionErrorHandler)
          cleanupBody?.()
          cleanupReq()
        })
      }

      if (streamOnly) {
        resolve({
          statusCode,
          headers: respHeaders,
          stream: finalStream,
          finalUrl: urlString
        })
        return
      }

      const chunks: Buffer[] = []
      let bufferedBytes = 0
      const onData = (chunk: Buffer) => {
        bufferedBytes += chunk.length
        if (bufferedBytes > maxResponseBodyBytes) {
          ;(
            finalStream as NodeJS.ReadableStream & {
              destroy?: (error?: Error) => void
            }
          ).destroy?.(
            new Error(
              `Response body too large for ${urlString} (${bufferedBytes} bytes > ${maxResponseBodyBytes} bytes)`
            )
          )
          return
        }
        chunks.push(chunk)
      }
      const onEnd = async () => {
        try {
          const responseBuffer = Buffer.concat(chunks)
          cleanupBody?.()

          if (options.responseType === 'buffer') {
            resolve({
              statusCode,
              headers: respHeaders,
              body: responseBuffer,
              finalUrl: urlString
            })
            return
          }

          const responseBody = await parseResponseBody(
            responseBuffer,
            respHeaders['content-type']
          )
          resolve({
            statusCode,
            headers: respHeaders,
            body: responseBody,
            finalUrl: urlString
          })
        } catch (err) {
          reject(
            new Error(
              `Error processing response body for ${urlString}: ${err instanceof Error ? err.message : String(err)}`
            )
          )
        } finally {
          cleanupBody?.()
          cleanupReq()
        }
      }

      cleanupBody = () => {
        finalStream.removeListener('data', onData)
        finalStream.removeListener('end', onEnd)
        chunks.length = 0
        cleanupBody = undefined
      }
      finalStream.on('data', onData)
      finalStream.once('end', onEnd)
    })

    req.on('error', reqErrorHandler)
    req.on('timeout', reqTimeoutHandler)
    req.once('close', cleanupReq)

    if (payloadBuffer) {
      req.end(payloadBuffer)
    } else {
      req.end()
    }
  })
}

async function http1makeRequest(
  urlString: string,
  options: HttpRequestOptions = {}
): Promise<HttpRequestResult> {
  const { maxRetries = 3, proxy, signal } = options
  let attempt = 0

  while (true) {
    signal?.throwIfAborted()
    try {
      let finalUrl = urlString
      const useReverseProxy = shouldUseReverseProxy(proxy)
      if (useReverseProxy && proxy?.url) {
        finalUrl = `${proxy.url.replace(/\/+$/, '')}/${urlString}`
        logger(
          'debug',
          'Network',
          `Using reverse proxy: ${proxy.url} for ${urlString}`
        )
      }

      const url = new URL(finalUrl)
      const isHttps = url.protocol === 'https:'
      let agent = options.agent

      if (!agent && proxy?.url && !useReverseProxy) {
        if (proxy?.url) {
          const proxyAgent = await getProxyAgent()
          if (proxyAgent) {
            const proxyUrl = new URL(proxy.url)
            if (proxy.username && proxy.password) {
              proxyUrl.username = proxy.username
              proxyUrl.password = proxy.password
            }
            agent = new proxyAgent({ getProxyForUrl: () => proxyUrl.href })
            logger(
              'debug',
              'Network',
              `Using proxy for ${url.hostname}: ${proxy.url}`
            )
          } else {
            logger(
              'warn',
              'Network',
              'Proxy configured but proxy-agent not installed.'
            )
          }
        }

        if (!agent) {
          const useKeepAlive = !options.streamOnly
          agent = useKeepAlive
            ? isHttps
              ? httpsAgent
              : httpAgent
            : new (isHttps ? https : http).Agent({ keepAlive: false })
        }
      }

      const newOptions = { ...options, agent }

      return await _internalHttp1Request(finalUrl, newOptions)
    } catch (err) {
      signal?.throwIfAborted()
      const error = err as NodeJS.ErrnoException
      const code = error.code ? String(error.code) : ''
      const isRetryable = [
        'ECONNRESET',
        'ETIMEDOUT',
        'EPIPE',
        'ENETUNREACH',
        'EHOSTUNREACH'
      ].includes(code)

      if (isRetryable && attempt < maxRetries) {
        attempt++
        const retryDelay = 100 * 2 ** attempt
        logger(
          'warn',
          'Network',
          `Request for ${urlString} failed with ${code}. Retrying in ${retryDelay}ms... (Attempt ${attempt}/${maxRetries})`
        )
        await delay(retryDelay, undefined, { signal })
      } else {
        throw error
      }
    }
  }
}

async function makeRequest(
  urlString: string,
  options: HttpRequestOptions = {},
  nodelink?: NodelinkRuntime
): Promise<HttpRequestResult> {
  const {
    method = 'GET',
    headers: customHeaders = {},
    body,
    timeout = Math.max(1, options?.timeout ?? 30000),
    streamOnly = false,
    signal,
    disableBodyCompression = false,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    maxResponseBodyBytes = DEFAULT_MAX_RESPONSE_BODY_BYTES,
    _redirectsFollowed = 0
  } = options

  signal?.throwIfAborted()
  const finalNodeLink = nodelink || runtime.nodelink
  const logId = crypto.randomBytes(4).toString('hex')
  if (loggingConfig.debug?.network) {
    logger('debug', 'Network', `[${logId}] Request: ${method} ${urlString}`)
    logger(
      'debug',
      'Network',
      `[${logId}] Headers: ${JSON.stringify(customHeaders, (key, value) =>
        key.toLowerCase().includes('authorization') ||
        key.toLowerCase().includes('cookie')
          ? '[REDACTED]'
          : value
      )}`
    )
    if (body) {
      const bodySnippet =
        typeof body === 'string'
          ? body.substring(0, 200)
          : JSON.stringify(body).substring(0, 200)
      logger(
        'debug',
        'Network',
        `[${logId}] Body: ${bodySnippet}${bodySnippet.length === 200 ? '...' : ''}`
      )
    }
  }

  if (_redirectsFollowed > maxRedirects) {
    return Promise.reject(
      new Error(`Too many redirects (${maxRedirects}) for ${urlString}`)
    )
  }

  if (options.network?.proxy) {
    return http1makeRequest(urlString, options)
  }

  const localAddress = finalNodeLink?.routePlanner?.getIP?.() ?? undefined

  try {
    const url = new URL(urlString)
    if (http2FailedHosts.has(url.host)) {
      return http1makeRequest(urlString, { ...options, localAddress })
    }
  } catch {
    return http1makeRequest(urlString, { ...options, localAddress })
  }

  return new Promise((resolve, reject) => {
    let session: http2.ClientHttp2Session | undefined
    let responseHeadersReceived = false
    let fallbackStarted = false
    let currentUrl: URL | undefined

    let pooledEntry: Http2PooledSession | undefined
    let activeReq: Http2ActiveRequest | undefined
    let streamReleased = false

    const releaseStream = (): void => {
      if (streamReleased) return
      streamReleased = true
      if (pooledEntry) {
        if (activeReq) {
          pooledEntry.activeRequests.delete(activeReq)
          activeReq = undefined
        }
        pooledEntry.activeStreams = Math.max(0, pooledEntry.activeStreams - 1)
        if (pooledEntry.closed && pooledEntry.activeStreams === 0) {
          if (session && !session.closed && !session.destroyed) {
            try {
              session.close()
            } catch {}
          }
        }
      }
    }

    const handleHttp2Failure = (error: unknown): void => {
      if (responseHeadersReceived || fallbackStarted) return
      fallbackStarted = true
      releaseStream()
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      if (isProtocolOrAlpnFailure(error)) {
        try {
          const url = new URL(urlString)
          http2FailedHosts.add(url.host)
        } catch {}
      }
      resolve(http1makeRequest(urlString, { ...options, localAddress }))
    }

    const trySendHttp2Request = (retryCount = 0): void => {
      try {
        signal?.throwIfAborted()
        currentUrl = new URL(urlString)
        pooledEntry = getOrCreateHttp2Session(currentUrl.origin, localAddress)
        session = pooledEntry.session
        pooledEntry.activeStreams++
        pooledEntry.lastUsed = Date.now()
        streamReleased = false

        let req: http2.ClientHttp2Stream | undefined
        let reqClosed = false

        activeReq = {
          onSessionError: (error: Error) => {
            if (!responseHeadersReceived) {
              handleHttp2Failure(error)
            } else if (req && !req.destroyed) {
              req.destroy(error)
            }
          },
          onSessionGoaway: (_errorCode: number, _lastStreamID: number) => {
            if (!responseHeadersReceived && !reqClosed) {
              reqClosed = true
              try {
                req?.close(http2.constants.NGHTTP2_CANCEL)
              } catch {}
              releaseStream()
              if (retryCount < 2) {
                trySendHttp2Request(retryCount + 1)
              } else {
                handleHttp2Failure(new Error('GOAWAY received'))
              }
            }
          }
        }
        pooledEntry.activeRequests.add(activeReq)

        const h2Headers: http2.OutgoingHttpHeaders = {
          ':method': method,
          ':path': currentUrl.pathname + currentUrl.search,
          ':scheme': currentUrl.protocol.slice(0, -1),
          ':authority': currentUrl.host,
          'accept-encoding': hasZstd
            ? 'zstd, br, gzip, deflate'
            : 'br, gzip, deflate',
          'user-agent': 'Mozilla/5.0 (Node.js Http2Client)',
          dnt: '1',
          ...customHeaders
        }

        if (body && !['GET', 'HEAD'].includes(method)) {
          h2Headers['Content-Type'] =
            typeof body === 'object'
              ? 'application/json'
              : h2Headers['Content-Type']
          if (!disableBodyCompression) h2Headers['content-encoding'] = 'gzip'
        }

        try {
          req = session.request(h2Headers)
        } catch (reqErr) {
          if (pooledEntry) {
            pooledEntry.closed = true
            removeSessionFromPool(pooledEntry)
          }
          releaseStream()
          if (isRetryableHttp2Error(reqErr) && retryCount < 2) {
            trySendHttp2Request(retryCount + 1)
            return
          }
          handleHttp2Failure(reqErr)
          return
        }

        const handleRequestTimeout = (): void => {
          if (!responseHeadersReceived) {
            if (!reqClosed) {
              reqClosed = true
              req.close(http2.constants.NGHTTP2_CANCEL)
            }
            releaseStream()
            handleHttp2Failure(new Error(`HTTP/2 timeout for ${urlString}`))
            return
          }
          if (req.isPaused()) {
            req.setTimeout(0)
            return
          }
          req.destroy(
            new Error(`HTTP/2 response stream timeout for ${urlString}`)
          )
        }

        if (timeout) {
          req.on('timeout', handleRequestTimeout)
          req.on('pause', () => {
            if (responseHeadersReceived) req.setTimeout(0)
          })
          req.on('resume', () => {
            if (responseHeadersReceived) req.setTimeout(timeout)
          })
          req.setTimeout(timeout)
        }

        req.on('close', releaseStream)
        req.on('error', (err) => {
          releaseStream()
          if (responseHeadersReceived) return
          if (!reqClosed) reqClosed = true
          if (signal?.aborted) {
            handleHttp2Failure(err)
            return
          }
          if (isRetryableHttp2Error(err) && retryCount < 2) {
            if (pooledEntry) {
              pooledEntry.closed = true
              removeSessionFromPool(pooledEntry)
            }
            trySendHttp2Request(retryCount + 1)
            return
          }
          handleHttp2Failure(err)
          if (!fallbackStarted) {
            reject(
              new Error(`HTTP/2 request error for ${urlString}: ${err.message}`)
            )
          }
        })

        req.on('response', async (headers) => {
          responseHeadersReceived = true
          req.setTimeout(0)
          const statusHeader = headers[':status']
          const rawStatus =
            typeof statusHeader === 'number'
              ? statusHeader
              : Number(statusHeader)
          const statusCode = Number.isNaN(rawStatus) ? undefined : rawStatus

          if (statusCode === 429) {
            finalNodeLink?.routePlanner?.banIP?.(localAddress)
          }

          const locationHeader = headers.location
          const location = Array.isArray(locationHeader)
            ? locationHeader[0]
            : locationHeader

          if (
            REDIRECT_STATUS_CODES.includes(
              (statusCode ?? 0) as (typeof REDIRECT_STATUS_CODES)[number]
            ) &&
            location &&
            currentUrl
          ) {
            if (!reqClosed) {
              reqClosed = true
              req.close(http2.constants.NGHTTP2_NO_ERROR)
            }
            releaseStream()
            try {
              const redirect = resolveRedirect(
                currentUrl,
                location,
                statusCode ?? 0,
                headers,
                options
              )
              return resolve(
                makeRequest(redirect.url, redirect.options, finalNodeLink)
              )
            } catch (err) {
              return reject(err)
            }
          }

          const isNoBodyResponse =
            method === 'HEAD' ||
            statusCode === 204 ||
            statusCode === 304 ||
            (statusCode !== undefined && statusCode >= 100 && statusCode < 200)

          if (isNoBodyResponse) {
            if (streamOnly) {
              req.on('end', releaseStream)
              req.on('error', releaseStream)
              req.on('close', releaseStream)
              return resolve({
                statusCode,
                headers,
                stream: req,
                finalUrl: urlString
              })
            }
            releaseStream()
            return resolve({
              statusCode,
              headers,
              body: options.responseType === 'buffer' ? Buffer.alloc(0) : '',
              finalUrl: urlString
            })
          }

          let responseStream: NodeJS.ReadableStream = req
          const encodingHeader = headers['content-encoding']
          const encoding = Array.isArray(encodingHeader)
            ? encodingHeader.join(',')
            : String(encodingHeader || '')
          if (encoding === 'zstd' && hasZstd)
            responseStream = req.pipe(zlib.createZstdDecompress())
          else if (encoding === 'br')
            responseStream = req.pipe(zlib.createBrotliDecompress())
          else if (encoding === 'gzip')
            responseStream = req.pipe(zlib.createGunzip())
          else if (encoding === 'deflate')
            responseStream = req.pipe(zlib.createInflate())

          if (signal && responseStream !== req)
            addAbortSignal(signal, responseStream as Readable)

          if (streamOnly) {
            responseStream.on('end', releaseStream)
            responseStream.on('error', releaseStream)
            responseStream.on('close', releaseStream)
            return resolve({
              statusCode,
              headers,
              stream: responseStream,
              finalUrl: urlString
            })
          }

          try {
            const chunks: Buffer[] = []
            let bufferedBytes = 0
            for await (const chunk of responseStream) {
              const bufferChunk = chunk as Buffer
              bufferedBytes += bufferChunk.length
              if (bufferedBytes > maxResponseBodyBytes) {
                throw new Error(
                  `Response body too large for ${urlString} (${bufferedBytes} bytes > ${maxResponseBodyBytes} bytes)`
                )
              }
              chunks.push(bufferChunk)
            }
            const responseBuffer = Buffer.concat(chunks)
            if (options.responseType === 'buffer') {
              return resolve({
                statusCode,
                headers,
                body: responseBuffer,
                finalUrl: urlString
              })
            }

            const responseBody = await parseResponseBody(
              responseBuffer,
              headers['content-type']
            )
            if (loggingConfig.debug?.network) {
              const bodySnippet =
                typeof responseBody === 'string'
                  ? responseBody.substring(0, 200)
                  : JSON.stringify(responseBody).substring(0, 200)
              logger(
                'debug',
                'Network',
                `[${logId}] Response Status: ${statusCode}`
              )
              logger(
                'debug',
                'Network',
                `[${logId}] Response Body: ${bodySnippet}${bodySnippet.length === 200 ? '...' : ''}`
              )
            }

            resolve({
              statusCode,
              headers,
              body: responseBody,
              finalUrl: urlString
            })
          } catch (err) {
            resolve({
              statusCode,
              headers,
              error: err instanceof Error ? err.message : String(err)
            })
          } finally {
            if (!streamOnly) releaseStream()
          }
        })

        if (signal) addAbortSignal(signal, req)
        if (body && !['GET', 'HEAD'].includes(method)) {
          if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
            req.end(Buffer.from(body))
          } else {
            const payload = JSON.stringify(body)
            if (
              disableBodyCompression ||
              h2Headers['content-encoding'] !== 'gzip'
            ) {
              req.end(payload)
            } else {
              zlib.gzip(payload, (err, data) => {
                if (err) {
                  req.close(http2.constants.NGHTTP2_INTERNAL_ERROR)
                  releaseStream()
                  return reject(
                    new Error(`Gzip error for ${urlString}: ${err.message}`)
                  )
                }
                req.end(data)
              })
            }
          }
        } else {
          req.end()
        }
      } catch (e) {
        handleHttp2Failure(e)
      }
    }

    trySendHttp2Request(0)
  })
}

async function checkDependencyUpdates(
  credentialManager?: CredentialManager
): Promise<void> {
  const coreDeps = [
    '@performanc/voice',
    '@performanc/pwsl-server',
    '@toddynnn/symphonia-decoder',
    '@toddynnn/voice-opus',
    '@ecliptia/faad2-wasm',
    '@ecliptia/seekable-stream'
  ]

  const localVersions: Array<{ name: string; version: string }> = []

  for (const dep of coreDeps) {
    try {
      const depPath = path.join(
        process.cwd(),
        'node_modules',
        dep,
        'package.json'
      )
      const version = JSON.parse(fs.readFileSync(depPath, 'utf8')).version
      localVersions.push({ name: dep, version })
    } catch {
    }
  }

  if (localVersions.length > 0) {
    logger(
      'info',
      'Server',
      `Installed core packages: ${localVersions.map((v) => `${v.name}@${v.version}`).join(', ')}`
    )
  }

  const CHECK_INTERVAL_MS = 10 * 60 * 1000 // 10 minutes
  const now = Date.now()
  let latestVersions: Record<
    string,
    { version: string; source: 'NPM' | 'GitHub' }
  > = {}
  let isCacheValid = false

  if (credentialManager) {
    const cache = credentialManager.get<{
      ts: number
      versions: Record<string, { version: string; source: 'NPM' | 'GitHub' }>
    }>('runtime.dependencies.latest')

    if (cache && now - cache.ts < CHECK_INTERVAL_MS) {
      latestVersions = cache.versions
      isCacheValid = true
    }
  }

  if (!isCacheValid) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)

    try {
      const deps =
        (packageJson as { dependencies?: Record<string, string> })
          .dependencies || {}

      await Promise.all(
        coreDeps.map(async (dep) => {
          try {
            const declaredVersion = deps[dep] || ''
            let latestVersionStr = ''
            let source: 'NPM' | 'GitHub' = 'NPM'

            if (
              declaredVersion.startsWith('github:') ||
              (declaredVersion.includes('/') && !declaredVersion.includes(':'))
            ) {
              source = 'GitHub'
              const repo = declaredVersion.replace('github:', '').split('#')[0]
              const branch = declaredVersion.split('#')[1] || 'main'
              const response = await fetch(
                `https://raw.githubusercontent.com/${repo}/${branch}/package.json`,
                { signal: controller.signal }
              )
              if (response.ok) {
                const data = (await response.json()) as { version: string }
                latestVersionStr = data.version
              }
            } else if (
              !declaredVersion.includes(':') &&
              !declaredVersion.includes('/')
            ) {
              const response = await fetch(
                `https://registry.npmjs.org/${dep}/latest`,
                {
                  signal: controller.signal
                }
              )
              if (response.ok) {
                const data = (await response.json()) as { version: string }
                latestVersionStr = data.version
              }
            }

            if (latestVersionStr) {
              latestVersions[dep] = { version: latestVersionStr, source }
            }
          } catch {
          }
        })
      )

      if (credentialManager && Object.keys(latestVersions).length > 0) {
        credentialManager.set(
          'runtime.dependencies.latest',
          { ts: now, versions: latestVersions },
          24 * 60 * 60 * 1000
        )
      }
    } catch (error) {
      logger(
        'debug',
        'Server',
        `Failed to check dependency updates: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      clearTimeout(timeout)
    }
  }

  const updates: Array<{
    name: string
    current: string
    latest: string
    source: 'NPM' | 'GitHub'
  }> = []

  for (const local of localVersions) {
    const latest = latestVersions[local.name]
    if (!latest || local.version === latest.version) continue

    const currentSemver = parseSemver(local.version)
    const latestSemver = parseSemver(latest.version)

    if (currentSemver && latestSemver) {
      const isNewer =
        latestSemver.major > currentSemver.major ||
        (latestSemver.major === currentSemver.major &&
          latestSemver.minor > currentSemver.minor) ||
        (latestSemver.major === currentSemver.major &&
          latestSemver.minor === currentSemver.minor &&
          latestSemver.patch > currentSemver.patch)

      if (isNewer) {
        updates.push({
          name: local.name,
          current: local.version,
          latest: latest.version,
          source: latest.source
        })
      }
    }
  }

  if (updates.length > 0) {
    logger(
      'warn',
      'Server',
      'The following core dependencies have updates available and will be automatically updated:'
    )

    for (const update of updates) {
      logger(
        'warn',
        'Server',
        ` - ${update.name}: ${update.current} -> \x1b[1m\x1b[32m${update.latest}\x1b[0m (${update.source})`
      )
    }

    try {
      logger('info', 'Server', `Running automatic update for core packages...`)

      const isBun =
        process.versions.bun &&
        fs.existsSync(path.resolve(process.cwd(), 'bun.lock'))
      const isPnpm =
        fs.existsSync(path.resolve(process.cwd(), 'pnpm-lock.yaml')) && !isBun
      const deps =
        (packageJson as { dependencies?: Record<string, string> })
          .dependencies || {}
      const pkgTargets = updates
        .map((u) => {
          if (u.source === 'GitHub') {
            const spec = deps[u.name]
            if (spec) return `"${u.name}@${spec}"`
          }
          return `"${u.name}@^${u.latest}"`
        })
        .join(' ')
      const cmd = isPnpm
        ? `pnpm add ${pkgTargets}`
        : isBun
          ? `bun add ${pkgTargets}`
          : `npm install ${pkgTargets} --save`

      execSync(cmd, { stdio: 'inherit' })

      const versionChanged = updates.some((update) => {
        try {
          const depPath = path.join(
            process.cwd(),
            'node_modules',
            update.name,
            'package.json'
          )
          const newVer = JSON.parse(fs.readFileSync(depPath, 'utf8')).version
          return newVer !== update.current
        } catch {
          return false
        }
      })

      if (!versionChanged) {
        logger(
          'warn',
          'Server',
          'Dependency update did not change installed version. Skipping automatic restart to prevent boot loop.'
        )
        return
      }

      logger(
        'info',
        'Server',
        'Dependencies updated successfully. Restarting process to apply changes...'
      )

      const { spawn } = await import('node:child_process')
      const runtimeFlags = process.execArgv.filter(
        (arg) =>
          arg.startsWith('--dns-result-order=') ||
          arg === '--experimental-strip-types'
      )
      const child = spawn(
        process.execPath,
        [...runtimeFlags, ...process.argv.slice(1)],
        {
          stdio: 'inherit',
          env: process.env
        } as import('node:child_process').SpawnOptions
      )

      child.on('exit', (code: number | null) => {
        process.exit(code ?? 0)
      })

      await new Promise(() => {})
    } catch (error) {
      logger(
        'error',
        'Server',
        `Failed to auto-update dependencies: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  } else if (Object.keys(latestVersions).length > 0) {
    logger('info', 'Server', 'All core packages are up to date.')
  }
}

async function checkForUpdates(): Promise<void> {
  logger('info', 'Git', 'Checking for updates...')
  try {
    const { exec } = await import('node:child_process')
    const util = await import('node:util')
    const execAsync = util.promisify(exec)

    await execAsync('git fetch', {
      stdio: 'ignore'
    } as import('node:child_process').ExecOptions)

    const { stdout: local } = await execAsync('git rev-parse HEAD', {
      encoding: 'utf8'
    })
    const { stdout: remote } = await execAsync('git rev-parse @{u}', {
      encoding: 'utf8'
    })

    if (local.trim() !== remote.trim()) {
      const { stdout: behind } = await execAsync(
        'git rev-list --right-only --count HEAD...@{u}',
        {
          encoding: 'utf8'
        }
      )
      const { stdout: remoteCommit } = await execAsync(
        'git log -1 --pretty=format:"%h - %s (%cr)" @{u}',
        { encoding: 'utf8' }
      )

      logger(
        'warn',
        'Git',
        `Your version is ${behind.trim()} commits behind the remote.`
      )
      logger('warn', 'Git', `Latest commit: ${remoteCommit.trim()}`)
      logger('warn', 'Git', 'Please run "git pull" to update.')
    } else {
      logger('info', 'Git', 'You are running the latest version.')
    }
  } catch (error) {
    logger(
      'warn',
      'Git',
      `Failed to check for updates: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function sendErrorResponse(
  req: ApiRequest,
  res: ApiResponse,
  status: number,
  error: string,
  message: string,
  path: string,
  trace = false
): void {
  const errorPayload = {
    timestamp: Date.now(),
    status,
    error,
    trace: trace ? new Error().stack : undefined,
    message,
    path
  }
  sendResponse(req, res, errorPayload, status, trace)
}

function cleanupHttpAgents(): void {
  try {
    httpAgent.destroy()
    httpsAgent.destroy()
    http2FailedHosts.clear()
    closeHttp2Pool()
    logger('info', 'Utils', 'HTTP agents cleaned up successfully')
  } catch (error) {
    logger(
      'error',
      'Utils',
      `Error cleaning up HTTP agents: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function applyEnvOverrides(
  config: Record<string, unknown>,
  prefix = 'NODELINK'
): void {
  for (const key in config) {
    if (!Object.hasOwn(config, key)) continue
    const envVarName = `${prefix}_${key.toUpperCase()}`
    const envValue = process.env[envVarName]
    const currentValue = config[key]

    if (envValue !== undefined) {
      if (typeof currentValue === 'boolean') {
        config[key] = envValue.toLowerCase() === 'true'
      } else if (typeof currentValue === 'number') {
        const numValue = Number(envValue)
        if (!Number.isNaN(numValue)) {
          config[key] = numValue
        } else {
          logger(
            'warn',
            'Config',
            `Environment variable ${envVarName} has non-numeric value "${envValue}"; expected a number, keeping default.`
          )
        }
      } else if (typeof currentValue === 'string') {
        config[key] = envValue
      } else if (Array.isArray(currentValue)) {
        let newValue: string[] | null = null
        try {
          const parsedArray = JSON.parse(envValue)
          if (Array.isArray(parsedArray)) newValue = parsedArray
        } catch {}

        if (!newValue) {
          const splitValue = envValue
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          if (splitValue.length > 0) newValue = splitValue
        }

        if (newValue) {
          config[key] = newValue
        } else {
          logger(
            'warn',
            'Config',
            `Environment variable ${envVarName} has invalid array value "${envValue}"; keeping default.`
          )
        }
      }
    } else if (
      typeof currentValue === 'object' &&
      currentValue !== null &&
      !Array.isArray(currentValue)
    ) {
      applyEnvOverrides(currentValue as Record<string, unknown>, envVarName)
    }
  }
}

export function getBestMatch<T extends BestMatchCandidate>(
  list: T[],
  original: BestMatchTrackInfo,
  options: BestMatchOptions = {}
): T | null {
  const { durationTolerance = 0.15, allowExplicit = true } = options

  const normalize = (str: string): string => {
    if (!str) return ''
    const collapseLetterSpacing = (value: string): string => {
      const tokens = value.split(/\s+/).filter(Boolean)
      if (tokens.length < 6) return value
      const singles = tokens.filter((token) => token.length === 1).length
      if (singles / tokens.length < 0.6) return value
      return tokens.join('')
    }
    return collapseLetterSpacing(str)
      .toLowerCase()
      .replace(/feat\.?/g, '')
      .replace(/ft\.?/g, '')
      .replace(
        /\s*\([^)]*(official|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.)[^)]*\)/gi,
        ''
      )
      .replace(
        /\s*\[[^\]]*(official|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.|scrapped|unreleased|demo|leak|loop|bonus)[^\]]*\]/gi,
        ''
      )
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .trim()
  }

  const specKeywords = [
    'remix',
    'orchestral',
    'live',
    'cover',
    'acoustic',
    'instrumental',
    'karaoke',
    'radio',
    'edit',
    'extended',
    'slowed',
    'reverb'
  ]
  const specPatterns = specKeywords.map(
    (k) => new RegExp(`(^|[^\\p{L}\\p{N}])${k}([^\\p{L}\\p{N}]|$)`, 'iu')
  )
  const findSpec = (str: string): string[] =>
    specKeywords.filter((_, i) => specPatterns[i]?.test(str) ?? false)

  const originalTitle = original.title.toLowerCase()
  const originalSpec = findSpec(originalTitle)
  const isOriginalExplicit =
    original.uri?.includes('explicit=true') ||
    originalTitle.includes('explicit')

  const targetDuration = original.length
  const allowedDiff = targetDuration * durationTolerance
  const normOriginalTitle = normalize(original.title)
  const normOriginalAuthor = normalize(original.author)
  const primaryTitleRaw =
    original.title
      .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '')
      .split(/\s*[-–—|]\s*/)[0] || ''
  const normPrimaryTitle = normalize(primaryTitleRaw)
  const primaryWords = new Set(
    normPrimaryTitle.split(/\s+/).filter((w) => w.length > 0)
  )
  let cleanTitleForWords = normOriginalTitle
  if (normOriginalAuthor && cleanTitleForWords.includes(normOriginalAuthor)) {
    const stripped = cleanTitleForWords.replace(normOriginalAuthor, '').trim()
    if (stripped.length >= 2) cleanTitleForWords = stripped
  }
  const originalWords = new Set(
    cleanTitleForWords
      .split(/\s+/)
      .filter((w) => w.length > 0)
  )
  const originalArtists = original.author
    ? original.author
        .split(/[,/&]/)
        .map((a) => normalize(a))
        .filter((a) => a.length > 0)
    : []

  const standardTagWords = new Set([
    'official',
    'video',
    'audio',
    'mv',
    'visualizer',
    'color',
    'coded',
    'hd',
    '4k',
    'prod',
    'lyric',
    'lyrics',
    'topic',
    'explicit',
    'clean',
    'scrapped',
    'unreleased',
    'demo',
    'leak',
    'loop',
    'bonus',
    'remastered'
  ])
  const standardTagPattern =
    /\(\s*[^)]*(official|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.)[^)]*\)|\[\s*[^\]]*(official|video|audio|mv|visualizer|color\s*coded|hd|4k|prod\.|scrapped|unreleased|demo|leak|loop|bonus)[^\]]*\]/gi

  const extraBracketTags = (str: string): string[] => {
    const tags: string[] = []
    for (const match of str
      .replace(standardTagPattern, '')
      .matchAll(/[\(\[]([^\)\]]+)[\)\]]/g)) {
      const tag = normalize(match[1] ?? '')
      if (!tag) continue
      if (
        originalArtists.some(
          (artist) => tag.includes(artist) || artist.includes(tag)
        )
      )
        continue
      tags.push(tag)
    }
    return tags
  }

  const expectedWords = new Set(originalWords)
  for (const word of normOriginalAuthor.split(/\s+/)) {
    if (word) expectedWords.add(word)
  }
  for (const artist of originalArtists) {
    for (const word of artist.split(/\s+/)) {
      if (word) expectedWords.add(word)
    }
  }
  const originalExtraTags = extraBracketTags(original.title.toLowerCase())

  const scored = list.map((item) => {
    const itemTitle = item.info.title.toLowerCase()
    const normItemTitle = normalize(itemTitle)
    const normItemAuthor = normalize(item.info.author)
    const itemSpec = findSpec(itemTitle)
    const isItemClean =
      itemTitle.includes('clean') || itemTitle.includes('radio edit')
    let score = 0

    const itemWords = normItemTitle.split(/\s+/).filter((w) => w.length > 0)
    const itemWordsSet = new Set(itemWords)

    let overlap = 0
    for (const word of originalWords) {
      if (itemWordsSet.has(word)) {
        overlap++
      } else if (
        word.length >= 2 &&
        (normItemTitle.includes(word) || word.includes(normItemTitle))
      ) {
        overlap += 0.8
      } else {
        for (const iw of itemWords) {
          if (
            (iw.length >= 4 && word.startsWith(iw)) ||
            (word.length >= 4 && iw.startsWith(word))
          ) {
            overlap += 0.8
            break
          }
        }
      }
    }
    let primaryOverlap = 0
    if (primaryWords.size >= 2 && primaryWords.size < originalWords.size) {
      for (const word of primaryWords) {
        if (itemWordsSet.has(word)) {
          primaryOverlap++
        } else if (
          word.length >= 2 &&
          (normItemTitle.includes(word) || word.includes(normItemTitle))
        ) {
          primaryOverlap += 0.8
        } else {
          for (const iw of itemWords) {
            if (
              (iw.length >= 4 && word.startsWith(iw)) ||
              (word.length >= 4 && iw.startsWith(word))
            ) {
              primaryOverlap += 0.8
              break
            }
          }
        }
      }
    }

    const overallRatio = overlap / Math.max(originalWords.size, 1)
    const primaryRatio =
      primaryWords.size >= 2 ? primaryOverlap / primaryWords.size : 0
    const effectiveRatio =
      primaryWords.size >= 2 && primaryWords.size < originalWords.size
        ? Math.max(overallRatio, primaryRatio * 0.95)
        : overallRatio

    score += effectiveRatio * 300

    const extraWords = itemWords.filter(
      (word) =>
        word.length > 1 &&
        !expectedWords.has(word) &&
        !standardTagWords.has(word)
    )
    const precision = itemWords.length
      ? (itemWords.length - extraWords.length) / itemWords.length
      : 1
    score += precision * 80
    score -= extraWords.length * 45

    if (
      originalExtraTags.length === 0 &&
      extraBracketTags(itemTitle).length > 0
    )
      score -= 120

    for (const spec of specKeywords) {
      const inOriginal = originalSpec.includes(spec)
      const inItem = itemSpec.includes(spec)
      if (inOriginal && inItem) score += 200
      if (inOriginal !== inItem) score -= 300
    }

    if (isOriginalExplicit && !allowExplicit) {
      if (isItemClean) score += 500
    }

    let authorMatched = false
    if (
      (normOriginalAuthor && normItemAuthor.includes(normOriginalAuthor)) ||
      (normItemAuthor && normOriginalAuthor.includes(normItemAuthor))
    ) {
      score += 150
      authorMatched = true
    } else {
      for (const artist of originalArtists) {
        if (
          artist.length >= 2 &&
          (normItemAuthor.includes(artist) || artist.includes(normItemAuthor))
        ) {
          score += 150
          authorMatched = true
          break
        }
      }
    }

    if (!authorMatched) {
      for (const artist of originalArtists) {
        if (
          artist.length >= 2 &&
          (normItemTitle.includes(artist) || itemTitle.includes(artist))
        ) {
          score += 100
          authorMatched = true
          break
        }
      }
    }

    if (!authorMatched && normOriginalAuthor && normItemAuthor) {
      const longer =
        normOriginalAuthor.length > normItemAuthor.length
          ? normOriginalAuthor
          : normItemAuthor
      const shorter =
        normOriginalAuthor.length > normItemAuthor.length
          ? normItemAuthor
          : normOriginalAuthor
      if (shorter.length > 2 && longer.includes(shorter)) {
        score += 100
        authorMatched = true
      }
    }

    if (!authorMatched && normOriginalAuthor && normItemAuthor) {
      const authorWords = normOriginalAuthor
        .split(/\s+/)
        .filter((w) => w.length >= 4)
      for (const w of authorWords) {
        if (normItemAuthor.includes(w) || normItemTitle.includes(w)) {
          score += 100
          authorMatched = true
          break
        }
      }
    }

    if (!authorMatched && normItemAuthor && normItemAuthor.length >= 3) {
      if (normOriginalTitle.includes(normItemAuthor)) {
        score += 100
        authorMatched = true
      }
    }

    const isEpisode =
      original.uri?.includes('/episode/') ||
      original.uri?.includes('/chapter/')

    if (targetDuration > 0) {
      const diff = Math.abs(item.info.length - targetDuration)
      if (diff <= allowedDiff) {
        score += (1 - diff / allowedDiff) * 100
        if (diff <= 3) score += 40
      } else if (!isEpisode) {
        score -= 100
      }
    }

    if (itemTitle.includes('official audio') || itemTitle.includes('topic'))
      score += 50

    return { item, score }
  })

  scored.sort((a, b) => b.score - a.score)

  const best = scored[0]
  if (
    !best ||
    (options.minScore !== undefined && best.score < options.minScore)
  )
    return null

  return best.item
}

function cleanupLogger(): void {
  if (logRotationInterval) {
    clearInterval(logRotationInterval)
    logRotationInterval = null
  }

  if (logCleanupInterval) {
    clearInterval(logCleanupInterval)
    logCleanupInterval = null
  }

  if (logStream) {
    logStream.end()
    logStream = null
  }
}

async function fetchSponsorBlockSegments(
  videoId: string,
  categories: string[],
  actionTypes: string[],
  apiBase = 'https://sponsor.ajay.app',
  proxy?: HttpProxyConfig
): Promise<SponsorBlockSegment[]> {
  const hash = crypto.hash('sha256', videoId, 'hex')
  const prefix = hash.substring(0, 4)

  const params = new URLSearchParams()
  for (const cat of categories) params.append('category', cat)
  for (const action of actionTypes) params.append('actionType', action)

  const url = `${apiBase.replace(/\/+$/, '')}/api/skipSegments/${prefix}?${params.toString()}`

  logger(
    'debug',
    'SponsorBlock',
    `Fetching segments for video ${videoId} (prefix: ${prefix}) from ${url}`
  )

  try {
    const startTime = Date.now()
    const result = await makeRequest(url, { method: 'GET', proxy })
    const duration = Date.now() - startTime

    if (result.statusCode !== 200) {
      logger(
        'warn',
        'SponsorBlock',
        `API returned status ${result.statusCode} for video ${videoId} after ${duration}ms`
      )
      return []
    }

    if (!Array.isArray(result.body)) {
      logger(
        'debug',
        'SponsorBlock',
        `No segments found for prefix ${prefix} (Status: ${result.statusCode}, Duration: ${duration}ms)`
      )
      return []
    }

    const videoMatch = (
      result.body as Array<{
        videoID: string
        segments: Array<SponsorBlockSegment>
      }>
    ).find((entry) => entry.videoID === videoId)

    if (!videoMatch?.segments) {
      logger(
        'debug',
        'SponsorBlock',
        `No exact match for video ${videoId} in prefix results (Results: ${result.body.length}, Duration: ${duration}ms)`
      )
      return []
    }

    logger(
      'debug',
      'SponsorBlock',
      `Successfully loaded ${videoMatch.segments.length} segments for video ${videoId} in ${duration}ms`
    )

    return videoMatch.segments.map((s) => ({
      uuid: s.uuid,
      start: Math.round(s.start * 1000),
      end: Math.round(s.end * 1000),
      category: s.category,
      actionType: s.actionType,
      votes: s.votes,
      locked: s.locked,
      videoDuration: Math.round(s.videoDuration * 1000),
      description: s.description || ''
    }))
  } catch (error) {
    logger(
      'warn',
      'SponsorBlock',
      `Failed to fetch segments for video ${videoId}:`,
      error
    )
    return []
  }
}

function capTotalTracks(total: number, max: unknown): number {
  return typeof max === 'number' && Number.isFinite(max) && max > 0
    ? Math.min(total, max)
    : total
}

export {
  applyEnvOverrides,
  capTotalTracks,
  checkDependencyUpdates,
  checkForUpdates,
  cleanupHttpAgents,
  cleanupLogger,
  closeHttp2Pool,
  decodeTrack,
  defaultSanitizer,
  encodeTrack,
  fetchSponsorBlockSegments,
  generateRandomLetters,
  getDependencyVersion,
  getGitInfo,
  getStats,
  getVersion,
  http1makeRequest,
  initLogger,
  LogSanitizer,
  logger,
  makeRequest,
  parseClient,
  parseSemver,
  sendErrorResponse,
  sendResponse,
  validateProperty,
  verifyDiscordID,
  verifyMethod
}
