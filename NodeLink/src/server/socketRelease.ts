import type { EventEmitter } from 'node:events'
import type { Socket as NetSocket } from 'node:net'

const pendingReleases = new WeakMap<NetSocket, Array<() => void>>()

export function trackSocketRelease(
  socket: NetSocket,
  release: () => void
): void {
  const releases = pendingReleases.get(socket)
  if (releases) {
    releases.push(release)
    return
  }

  pendingReleases.set(socket, [release])
  socket.once('close', () => releaseSocket(socket))
}

function releaseSocket(socket: NetSocket): void {
  const releases = pendingReleases.get(socket)
  if (!releases) return

  pendingReleases.delete(socket)
  for (const release of releases) {
    release()
  }
}

export function bindWebSocketRelease(
  ws: EventEmitter & { destroy?: () => void },
  socket: NetSocket
): void {
  ws.once('close', () => releaseSocket(socket))

  const destroy = ws.destroy
  if (typeof destroy !== 'function') return

  ws.destroy = function (this: unknown) {
    releaseSocket(socket)
    return destroy.call(this)
  }
}
