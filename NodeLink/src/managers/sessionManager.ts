import type {
  NodelinkServer,
  Player,
  PlayerManagerConstructor,
  RequestShim,
  Session,
  SessionSocket
} from '../typings/index.types.ts'
import type { ClientInfo } from '../typings/shared.types.ts'
import { generateRandomLetters, logger } from '../utils.ts'
import GroupManager from './groupManager.ts'

export default class SessionManager {
  private readonly nodelink: NodelinkServer

  private readonly PlayerManagerClass: PlayerManagerConstructor | null

  public readonly activeSessions: Map<string, Session>

  public readonly resumableSessions: Map<string, Session>

  constructor(
    nodelink: NodelinkServer,
    PlayerManagerClass: PlayerManagerConstructor | null
  ) {
    this.nodelink = nodelink
    this.PlayerManagerClass = PlayerManagerClass
    this.activeSessions = new Map()
    this.resumableSessions = new Map()
  }

  public create(
    request: RequestShim,
    socket: SessionSocket,
    clientInfo: ClientInfo
  ): string {
    if (!this.PlayerManagerClass) {
      throw new Error('Discord player sessions are disabled')
    }
    const sessionId = generateRandomLetters(16)
    logger(
      'debug',
      'SessionManager',
      `New session created with ID ${sessionId}`
    )

    const players = new this.PlayerManagerClass(this.nodelink, sessionId)

    const session: Session = {
      id: sessionId,
      clientInfo,
      userId: request.headers['user-id'] as string | string[] | undefined,
      socket,
      players,
      groups: new GroupManager(),
      resuming: false,
      timeout: 60,
      isPaused: false,
      eventQueue: [],
      timeoutFuture: null,
      queueOrSend(data: string): void {
        if (this.isPaused && this.resuming) {
          this.eventQueue.push(data)
          return
        }

        this.socket?.send(data)
      }
    }

    this.activeSessions.set(sessionId, session)
    return sessionId
  }

  public pause(sessionId: string): void {
    if (this.resumableSessions.has(sessionId)) {
      logger(
        'debug',
        'SessionManager',
        `Session ${sessionId} is already paused.`
      )
      return
    }

    const session = this.activeSessions.get(sessionId)
    if (!session) return

    logger(
      'info',
      'SessionManager',
      `Pausing session ${sessionId} for resuming (timeout: ${session.timeout}s).`
    )

    this.activeSessions.delete(sessionId)
    session.isPaused = true
    session.socket = null
    this.resumableSessions.set(sessionId, session)

    session.timeoutFuture = setTimeout(() => {
      logger(
        'info',
        'SessionManager',
        `Session ${sessionId} resume timeout expired after ${session.timeout}s. Destroying.`
      )
      this.resumableSessions.delete(sessionId)
      void this.destroy(session)
    }, session.timeout * 1000)
  }

  public resume(sessionId: string, newSocket: SessionSocket): Session | null {
    const session = this.resumableSessions.get(sessionId)
    if (!session) return null

    logger('info', 'SessionManager', `Resuming session ${sessionId}.`)
    this.resumableSessions.delete(sessionId)

    if (session.timeoutFuture) {
      clearTimeout(session.timeoutFuture)
      session.timeoutFuture = null
    }

    session.socket = newSocket
    session.isPaused = false
    this.activeSessions.set(sessionId, session)

    return session
  }

  public async destroy(session: Session | undefined): Promise<void> {
    if (!session) return

    if (session.timeoutFuture) {
      clearTimeout(session.timeoutFuture)
      session.timeoutFuture = null
    }

    logger(
      'debug',
      'SessionManager',
      `Destroying session ${session.id} and its players.`
    )
    const { players } = session

    for (const player of players.players.values()) {
      try {
        await players.destroy(player.guildId)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger(
          'error',
          'SessionManager',
          `Failed to destroy player for guild ${player.guildId} during session destruction: ${message}`
        )
      }
    }

    session.groups.destroy()
    session.socket?.destroy?.()
  }

  public async shutdown(sessionId: string): Promise<void> {
    logger('debug', 'SessionManager', `Shutting down session ${sessionId}.`)
    const session = this.activeSessions.get(sessionId)
    if (session) {
      this.activeSessions.delete(sessionId)
      await this.destroy(session)
    }
  }

  public get(sessionId: string): Session | undefined {
    return (
      this.activeSessions.get(sessionId) ||
      this.resumableSessions.get(sessionId)
    )
  }

  public has(sessionId: string): boolean {
    return (
      this.activeSessions.has(sessionId) ||
      this.resumableSessions.has(sessionId)
    )
  }

  public isResumable(sessionId: string): boolean {
    return this.resumableSessions.has(sessionId)
  }

  public getPlayer(guildId: string): Player | null {
    for (const session of this.activeSessions.values()) {
      const player = session.players.get(guildId)
      if (player) return player
    }
    return null
  }

  public values(): IterableIterator<Session> {
    return this.activeSessions.values()
  }

  public get activeCount(): number {
    return this.activeSessions.size
  }

  public get resumableCount(): number {
    return this.resumableSessions.size
  }

  public clearSessions(): void {
    this.activeSessions.clear()
    this.resumableSessions.clear()
  }
}
