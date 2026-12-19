import type { OutgoingHttpHeaders } from 'node:http'
import { Writable } from 'node:stream'
import type { ResponseShim } from '../typings/index.types.ts'

export interface BunResponseShimOptions {
  resolve: (response: Response) => void

  onStreamStart?: () => void
}

function prematureClose(): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error('Premature close')
  error.code = 'ERR_STREAM_PREMATURE_CLOSE'
  return error
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export class BunResponseShim extends Writable implements ResponseShim {
  _status = 200
  _headers: OutgoingHttpHeaders = {}
  _body: (string | Buffer)[] = []
  headersSent = false

  private readonly resolveResponse: (response: Response) => void
  private readonly onStreamStart: (() => void) | undefined
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null
  private pendingWriteCallback: ((error?: Error | null) => void) | null = null
  private streaming = false
  private responded = false

  constructor(options: BunResponseShimOptions) {
    super({ highWaterMark: 64 * 1024 })
    this.resolveResponse = options.resolve
    this.onStreamStart = options.onStreamStart

    this.on('error', () => {})
  }

  get statusCode(): number {
    return this._status
  }

  set statusCode(value: number) {
    this._status = value
  }

  writeHead(
    status: number,
    headers?: Record<string, string | string[] | number>
  ): void {
    if (this.responded) return
    this._status = status
    if (headers) Object.assign(this._headers, headers)
  }

  setHeader(name: string, value: string | string[] | number): void {
    this._headers[name] = value
  }

  getHeader(name: string): string | string[] | undefined {
    const direct = this._headers[name]
    if (direct !== undefined) return direct as string | string[]

    const lower = name.toLowerCase()
    for (const [key, value] of Object.entries(this._headers)) {
      if (key.toLowerCase() === lower && value !== undefined) {
        return value as string | string[]
      }
    }
    return undefined
  }

  override end(...args: unknown[]): this {
    if (
      !this.streaming &&
      !this.responded &&
      !this.destroyed &&
      !this.writableEnded
    ) {
      const first = args[0]
      let body: Uint8Array<ArrayBuffer> | '' = ''
      if (typeof first === 'string') body = Buffer.from(first)
      else if (first instanceof Uint8Array) {
        body =
          first.buffer instanceof ArrayBuffer
            ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
            : Buffer.from(first)
      }

      if (this._body.length > 0) {
        const chunks = this._body.map((chunk) =>
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        )
        if (body !== '')
          chunks.push(
            Buffer.from(body.buffer, body.byteOffset, body.byteLength)
          )
        body = Buffer.concat(chunks)
        this._body = []
      }
      this.respond(body)

      const callback = args.find((arg) => typeof arg === 'function')
      return (super.end as (...params: unknown[]) => this).call(
        this,
        ...(callback ? [callback] : [])
      )
    }

    return (super.end as (...params: unknown[]) => this).call(this, ...args)
  }

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    if (!this.streaming) {
      if (this.responded) {
        callback()
        return
      }
      this.startStreaming()
    }

    const controller = this.controller
    if (!controller) {
      callback()
      return
    }

    const source = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
    const owned = new Uint8Array(source)

    try {
      controller.enqueue(owned)
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)))
      return
    }

    if ((controller.desiredSize ?? 1) > 0) {
      callback()
    } else {
      this.pendingWriteCallback = callback
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.closeController()
    callback()
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void
  ): void {
    const pending = this.pendingWriteCallback
    this.pendingWriteCallback = null
    if (pending) {
      pending(error ?? prematureClose())
    }

    if (this.controller) {
      try {
        this.controller.error(error ?? new Error('Response destroyed'))
      } catch {}
      this.controller = null
    } else if (!this.responded) {
      this.respond('Internal Server Error', 500)
    }

    callback(error)
  }

  private startStreaming(): void {
    this.streaming = true

    try {
      this.onStreamStart?.()
    } catch {}

    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller
        },
        pull: () => {
          const pending = this.pendingWriteCallback
          this.pendingWriteCallback = null
          pending?.()
        },
        cancel: () => {
          this.controller = null
          if (!this.destroyed) this.destroy()
        }
      },
      { highWaterMark: 8 }
    )

    this.respond(body)
  }

  private closeController(): void {
    const controller = this.controller
    this.controller = null
    if (!controller) return
    try {
      controller.close()
    } catch {}
  }

  private respond(
    body: ConstructorParameters<typeof Response>[0],
    statusOverride?: number
  ): void {
    if (this.responded) return
    this.responded = true
    this.headersSent = true

    const status = statusOverride ?? this._status
    const headers = new Headers()

    if (statusOverride === undefined) {
      for (const [key, value] of Object.entries(this._headers)) {
        if (value === undefined) continue
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, String(item))
        } else {
          headers.set(key, String(value))
        }
      }
    } else {
      headers.set('Content-Type', 'text/plain')
    }

    this.resolveResponse(
      new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
        status,
        headers
      })
    )
  }
}
