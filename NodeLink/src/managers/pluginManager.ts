import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { logger } from '../utils.ts'

const require = createRequire(import.meta.url)

export type PluginContextType =
  | 'master'
  | 'worker'
  | 'voice-worker'
  | 'source-worker'
  | 'micro-worker'
  | string

export type PluginHookName =
  | 'onPlayerCreate'
  | 'onPlayerDestroy'
  | 'onTrackStart'
  | 'onTrackEnd'
  | 'onTrackException'
  | 'onTrackStuck'
  | 'onSearch'
  | 'onResolve'
  | 'onRESTRequest'
  | 'onWebSocketMessage'
  | 'onIPCMessage'
  | string

export interface PluginDefinition {
  name: string
  source?: 'local' | 'npm' | string
  path?: string
  package?: string
}

export type PluginSpecificConfig = Record<string, unknown>

export type PluginConfigMap = Record<string, PluginSpecificConfig | undefined>

export interface PluginMeta {
  name: string
  version: string
  author: string
  topic: string | null
}

export interface PluginExecutionContext {
  type: PluginContextType
  workerId: number | string
  pluginName: string
  meta: PluginMeta
}

export type PluginExecutor = (
  nodelink: PluginManagerContext,
  config: PluginSpecificConfig,
  context: PluginExecutionContext
) => Promise<void> | void

export interface PluginModule {
  default: PluginExecutor
}

interface LoadedPluginEntry {
  name: string
  path: string
  module: PluginModule
  meta: PluginMeta
}

interface PluginPackageJson {
  version?: string
  author?: string | { name?: string }
  homepage?: string
  repository?: string | { url?: string }
  main?: string
}

export type PluginManagerContext = {
  options: {
    plugins?: PluginDefinition[]
    pluginConfig?: PluginConfigMap
  }
}

export default class PluginManager {
  public readonly nodelink: PluginManagerContext
  private readonly config: PluginDefinition[]
  private readonly pluginConfigs: PluginConfigMap
  private readonly pluginsDir: string
  public readonly loadedPlugins: Map<string, LoadedPluginEntry>
  private readonly hooks: Map<
    PluginHookName,
    Array<(...args: unknown[]) => void>
  >
  private readonly pluginHooks: Map<
    string,
    Set<{ name: PluginHookName; callback: (...args: unknown[]) => void }>
  >
  private executingPluginName: string | null = null

  constructor(nodelink: PluginManagerContext) {
    this.nodelink = nodelink
    this.config = Array.isArray(nodelink.options.plugins)
      ? nodelink.options.plugins
      : []
    this.pluginConfigs = nodelink.options.pluginConfig ?? {}
    this.pluginsDir = path.join(process.cwd(), 'plugins')
    this.loadedPlugins = new Map()
    this.hooks = new Map()
    this.pluginHooks = new Map()
  }

  public async load(contextType: PluginContextType): Promise<void> {
    logger(
      'info',
      'PluginManager',
      `Initializing plugins in ${contextType} context...`
    )

    try {
      await fs.access(this.pluginsDir)
    } catch {
      await fs.mkdir(this.pluginsDir, { recursive: true })
    }

    for (const pluginDef of this.config) {
      await this._loadPlugin(pluginDef, contextType)
    }

    logger('info', 'PluginManager', `Plugins processed for ${contextType}.`)
  }

  public registerHook(
    name: PluginHookName,
    callback: (...args: unknown[]) => void
  ): void {
    if (this.executingPluginName) {
      if (!this.pluginHooks.has(this.executingPluginName)) {
        this.pluginHooks.set(this.executingPluginName, new Set())
      }
      this.pluginHooks.get(this.executingPluginName)?.add({ name, callback })
    }

    if (!this.hooks.has(name)) {
      this.hooks.set(name, [])
    }
    this.hooks.get(name)?.push(callback)
  }

  public unloadPlugin(name: string): void {
    const pluginHooks = this.pluginHooks.get(name)
    if (pluginHooks) {
      for (const { name: hookName, callback } of pluginHooks) {
        const list = this.hooks.get(hookName)
        if (list) {
          const index = list.indexOf(callback)
          if (index !== -1) list.splice(index, 1)
        }
      }
      this.pluginHooks.delete(name)
    }

    this.loadedPlugins.delete(name)
    logger('info', 'PluginManager', `Unloaded plugin: ${name}`)
  }

  public async reloadPlugin(
    name: string,
    contextType: PluginContextType
  ): Promise<void> {
    const def = this.config.find((d) => d.name === name)
    if (!def) {
      throw new Error(`Plugin '${name}' not found in configuration.`)
    }

    this.unloadPlugin(name)
    await this._loadPlugin(def, contextType, true)
  }

  public callHook(name: PluginHookName, ...args: unknown[]): void {
    const callbacks = this.hooks.get(name)
    if (!callbacks) return

    for (const callback of callbacks) {
      try {
        callback(...args)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger('error', 'PluginManager', `Error in hook '${name}': ${message}`)
      }
    }
  }

  public async callHookAsync(
    name: PluginHookName,
    ...args: unknown[]
  ): Promise<void> {
    const callbacks = this.hooks.get(name)
    if (!callbacks) return

    await Promise.all(
      callbacks.map(async (callback) => {
        try {
          await callback(...args)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger(
            'error',
            'PluginManager',
            `Error in async hook '${name}': ${message}`
          )
        }
      })
    )
  }

  private async _findPackageJson(
    startPath: string
  ): Promise<PluginPackageJson | null> {
    let currentDir = path.dirname(startPath)

    while (currentDir !== path.parse(currentDir).root) {
      const pkgPath = path.join(currentDir, 'package.json')
      try {
        await fs.access(pkgPath)
        const data = await fs.readFile(pkgPath, 'utf-8')
        return this._parsePackageJson(data)
      } catch {
        if (path.basename(currentDir) === 'node_modules') break
        currentDir = path.dirname(currentDir)
      }
    }

    return null
  }

  private _parsePackageJson(raw: string): PluginPackageJson | null {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null

      const pkg = parsed as Record<string, unknown>
      const repository = pkg.repository
      const author = pkg.author

      return {
        version: typeof pkg.version === 'string' ? pkg.version : undefined,
        author:
          typeof author === 'string'
            ? author
            : author && typeof author === 'object'
              ? {
                  name:
                    typeof (author as Record<string, unknown>).name === 'string'
                      ? ((author as Record<string, unknown>).name as string)
                      : undefined
                }
              : undefined,
        homepage: typeof pkg.homepage === 'string' ? pkg.homepage : undefined,
        repository:
          typeof repository === 'string'
            ? repository
            : repository && typeof repository === 'object'
              ? {
                  url:
                    typeof (repository as Record<string, unknown>).url ===
                    'string'
                      ? ((repository as Record<string, unknown>).url as string)
                      : undefined
                }
              : undefined,
        main: typeof pkg.main === 'string' ? pkg.main : undefined
      }
    } catch {
      return null
    }
  }

  private _extractAuthor(pkg: PluginPackageJson): string | null {
    if (typeof pkg.author === 'string' && pkg.author.length > 0) {
      return pkg.author
    }

    if (
      pkg.author &&
      typeof pkg.author === 'object' &&
      typeof pkg.author.name === 'string' &&
      pkg.author.name.length > 0
    ) {
      return pkg.author.name
    }

    return null
  }

  private _extractTopic(pkg: PluginPackageJson): string | null {
    if (typeof pkg.homepage === 'string' && pkg.homepage.length > 0) {
      return pkg.homepage
    }

    if (
      pkg.repository &&
      typeof pkg.repository === 'object' &&
      typeof pkg.repository.url === 'string' &&
      pkg.repository.url.length > 0
    ) {
      return pkg.repository.url
    }

    if (typeof pkg.repository === 'string' && pkg.repository.length > 0) {
      return pkg.repository
    }

    return null
  }

  private _coercePluginModule(moduleValue: unknown): PluginModule | null {
    if (!moduleValue || typeof moduleValue !== 'object') return null

    const record = moduleValue as Record<string, unknown>
    if (typeof record.default !== 'function') return null

    return {
      default: record.default as PluginExecutor
    }
  }

  private async _loadPlugin(
    def: PluginDefinition,
    contextType: PluginContextType,
    forceReload = false
  ): Promise<void> {
    const { name, source, path: localPath, package: packageName } = def

    if (!name || name.trim().length === 0) return

    if (!forceReload && this.loadedPlugins.has(name)) {
      const cached = this.loadedPlugins.get(name)
      if (!cached) return

      await this._executePlugin(cached.module, name, contextType, cached.meta)
      return
    }

    try {
      let entryPoint: string | null = null
      const pluginMeta: PluginMeta = {
        name,
        version: '0.0.0',
        author: 'Unknown',
        topic: null
      }

      if (source === 'local') {
        const resolvedPath = path.resolve(this.pluginsDir, localPath || name)
        const stat = await fs.stat(resolvedPath)

        if (stat.isDirectory()) {
          const pkgPath = path.join(resolvedPath, 'package.json')
          try {
            const pkgData = await fs.readFile(pkgPath, 'utf-8')
            const pkg = this._parsePackageJson(pkgData)

            if (pkg?.version) pluginMeta.version = pkg.version

            const author = pkg ? this._extractAuthor(pkg) : null
            if (author) {
              pluginMeta.author = author
            }

            const topic = pkg ? this._extractTopic(pkg) : null
            if (topic) {
              pluginMeta.topic = topic
            }

            if (pkg?.main) {
              entryPoint = path.join(resolvedPath, pkg.main)
            } else {
              try {
                await fs.access(path.join(resolvedPath, 'index.ts'))
                entryPoint = path.join(resolvedPath, 'index.ts')
              } catch {
                entryPoint = path.join(resolvedPath, 'index.js')
              }
            }
          } catch {
            try {
              await fs.access(path.join(resolvedPath, 'index.ts'))
              entryPoint = path.join(resolvedPath, 'index.ts')
            } catch {
              entryPoint = path.join(resolvedPath, 'index.js')
            }
          }
        } else {
          entryPoint = resolvedPath
        }
      } else if (source === 'npm') {
        try {
          const pkgName = packageName || name
          entryPoint = require.resolve(pkgName)

          const pkg = await this._findPackageJson(entryPoint)
          if (pkg) {
            if (pkg.version) pluginMeta.version = pkg.version

            const author = this._extractAuthor(pkg)
            if (author) {
              pluginMeta.author = author
            }

            const topic = this._extractTopic(pkg)
            if (topic) {
              pluginMeta.topic = topic
            }
          }
        } catch (_e) {
          logger(
            'warn',
            'PluginManager',
            `NPM package '${packageName || name}' not found.`
          )
          return
        }
      }

      if (!entryPoint) return

      let fileUrl = pathToFileURL(entryPoint).href
      if (forceReload) {
        fileUrl += `?t=${Date.now()}`
      }
      const importedModule: unknown = await import(fileUrl)
      const pluginModule = this._coercePluginModule(importedModule)

      if (!pluginModule) {
        throw new Error(
          `Plugin '${name}' entry point must export a default function.`
        )
      }

      this.loadedPlugins.set(name, {
        name,
        path: entryPoint,
        module: pluginModule,
        meta: pluginMeta
      })

      this.executingPluginName = name
      try {
        await this._executePlugin(pluginModule, name, contextType, pluginMeta)
      } finally {
        this.executingPluginName = null
      }

      const author = `\x1b[36m${pluginMeta.author}\x1b[0m`
      const pluginName = `\x1b[1m\x1b[32m${name}\x1b[0m`
      const version = `\x1b[33mv${pluginMeta.version}\x1b[0m`
      const topic = pluginMeta.topic
        ? ` | \x1b[34mTopic:\x1b[0m ${pluginMeta.topic}`
        : ''

      const creditString = `[${author}] ${pluginName} ${version}${topic}`

      logger(
        'info',
        'PluginManager',
        `${forceReload ? 'Reloaded' : 'Loaded'}: ${creditString}`
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger(
        'error',
        'PluginManager',
        `Failed to load plugin '${name}': ${message}`
      )
    }
  }

  private async _executePlugin(
    pluginModule: PluginModule,
    name: string,
    contextType: PluginContextType,
    meta: PluginMeta
  ): Promise<void> {
    const specificConfig = this.pluginConfigs[name] || {}
    const context: PluginExecutionContext = {
      type: contextType,
      workerId: process.pid,
      pluginName: name,
      meta
    }

    try {
      await pluginModule.default(this.nodelink, specificConfig, context)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger(
        'error',
        'PluginManager',
        `Error executing plugin '${name}' in '${contextType}' context: ${message}`
      )
    }
  }
}
