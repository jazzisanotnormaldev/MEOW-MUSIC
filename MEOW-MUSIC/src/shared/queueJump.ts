
export type QueueTrackLike = {
  title?: string
  info?: { title?: string }
}

export type JumpQueueLike = {
  size?: number
  length?: number
  first?: QueueTrackLike | null
  toArray?: () => QueueTrackLike[]
  at?: (index: number) => QueueTrackLike | null | undefined
  dequeue?: () => QueueTrackLike | undefined
  shift?: () => QueueTrackLike | undefined
  add?: (...tracks: QueueTrackLike[]) => unknown
  move?: (from: number, to: number) => unknown
  [Symbol.iterator]?: () => Iterator<QueueTrackLike>
}

export type JumpablePlayer = {
  current?: QueueTrackLike | null
  queue?: JumpQueueLike | null
  destroyed?: boolean
  playing?: boolean
  paused?: boolean
  stop?: () => unknown
  skip?: (target?: number) => unknown
  play?: (track?: QueueTrackLike | null) => unknown
}

export type JumpTarget =
  | { kind: 'empty' }
  | { kind: 'no-input' }
  | { kind: 'invalid-position'; max: number }
  | { kind: 'not-found'; name: string }
  | { kind: 'already-playing'; name: string }
  | { kind: 'jump'; index: number; position: number; title: string | null }

const MAX_CHOICE_LENGTH = 100
const MAX_CHOICES = 25

const choiceLabel = (text: string) =>
  text.length <= MAX_CHOICE_LENGTH
    ? text
    : `${text.slice(0, MAX_CHOICE_LENGTH - 3).trimEnd()}...`

const choiceValue = (text: string) =>
  text.length <= MAX_CHOICE_LENGTH ? text : text.slice(0, MAX_CHOICE_LENGTH)

export const queueTrackTitle = (track?: QueueTrackLike | null) =>
  String(track?.info?.title ?? track?.title ?? '')

export const queueItems = (
  player?: JumpablePlayer | null
): QueueTrackLike[] => {
  const queue = player?.queue
  if (!queue) return []
  try {
    if (Array.isArray(queue)) return queue as QueueTrackLike[]
    if (typeof queue.toArray === 'function') return queue.toArray()
    if (typeof queue[Symbol.iterator] === 'function')
      return Array.from(queue as Iterable<QueueTrackLike>)
  } catch {}
  return []
}

export const queueSize = (player?: JumpablePlayer | null) => {
  const queue = player?.queue
  if (!queue) return 0
  if (typeof queue.size === 'number') return Math.max(0, queue.size)
  if (typeof queue.length === 'number') return Math.max(0, queue.length)
  return queueItems(player).length
}

const normalize = (value: string) => value.trim().toLowerCase()

const matchTitle = (titles: string[], wanted: string) => {
  if (!wanted) return -1
  const lowered = titles.map((title) => normalize(title))
  const exact = lowered.indexOf(wanted)
  if (exact !== -1) return exact
  const prefix = lowered.findIndex((title) => title.startsWith(wanted))
  if (prefix !== -1) return prefix
  return lowered.findIndex((title) => title.includes(wanted))
}

export const resolveJumpTarget = (
  player: JumpablePlayer | null | undefined,
  input: { position?: number; name?: string }
): JumpTarget => {
  const length = queueSize(player)
  if (!player || length === 0) return { kind: 'empty' }

  if (input.position !== undefined) {
    const position = input.position
    if (!Number.isInteger(position) || position < 1 || position > length) {
      return { kind: 'invalid-position', max: length }
    }

    return {
      kind: 'jump',
      index: position - 1,
      position,
      title: null
    }
  }

  if (input.name) {
    const items = queueItems(player)
    const wanted = normalize(input.name)
    const index = matchTitle(
      items.map((item) => queueTrackTitle(item)),
      wanted
    )

    if (index === -1) {
      return matchTitle([queueTrackTitle(player.current)], wanted) !== -1
        ? { kind: 'already-playing', name: input.name }
        : { kind: 'not-found', name: input.name }
    }

    return {
      kind: 'jump',
      index,
      position: index + 1,
      title: queueTrackTitle(items[index]) || input.name
    }
  }

  return { kind: 'no-input' }
}

const takeQueuedTrack = (
  player: JumpablePlayer,
  index: number
): QueueTrackLike | null => {
  const queue = player.queue
  if (!queue) return null

  try {
    if (Array.isArray(queue)) {
      const removed = (queue as QueueTrackLike[]).splice(index, 1)
      return removed[0] ?? null
    }

    const target =
      typeof queue.at === 'function'
        ? queue.at(index)
        : queueItems(player)[index]
    if (!target) return null

    if (
      typeof queue.move === 'function' &&
      typeof queue.dequeue === 'function'
    ) {
      queue.move(index, 0)
      return queue.dequeue() ?? null
    }

    if (
      typeof queue.add !== 'function' ||
      typeof queue.dequeue !== 'function'
    ) {
      return null
    }
    const items = queueItems(player)
    if (!items[index]) return null
    const drained: QueueTrackLike[] = []
    let item = queue.dequeue()
    while (item) {
      drained.push(item)
      item = queue.dequeue()
    }
    for (let i = 0; i < drained.length; i++) {
      if (i === index) continue
      queue.add(drained[i] as QueueTrackLike)
    }
    return drained[index] ?? null
  } catch {
    return null
  }
}

const restoreQueuedTrack = (
  player: JumpablePlayer,
  track: QueueTrackLike,
  index: number
) => {
  const queue = player.queue
  if (!queue) return
  try {
    if (Array.isArray(queue)) {
      ;(queue as QueueTrackLike[]).splice(index, 0, track)
      return
    }
    if (typeof queue.add !== 'function') return
    const before = queue.size ?? queueItems(player).length
    queue.add(track)
    if (typeof queue.move === 'function') queue.move(before, index)
  } catch {}
}

export const performQueueJump = async (
  player: JumpablePlayer | null | undefined,
  index: number
): Promise<boolean> => {
  if (
    !player ||
    player.destroyed === true ||
    !Number.isInteger(index) ||
    index < 0 ||
    typeof player.play !== 'function'
  ) {
    return false
  }

  const track = takeQueuedTrack(player, index)
  if (!track) return false

  try {
    await player.play(track)
  } catch {
    restoreQueuedTrack(player, track, index)
    return false
  }

  return !player.destroyed && player.playing !== false
}

export function createQueueAutocomplete(
  queue: QueueTrackLike[],
  focused: string,
  includePosition: true
): { name: string; value: number }[]
export function createQueueAutocomplete(
  queue: QueueTrackLike[],
  focused: string,
  includePosition?: false
): { name: string; value: string }[]
export function createQueueAutocomplete(
  queue: QueueTrackLike[],
  focused: string,
  includePosition = false
): { name: string; value: number | string }[] {
  const results: { name: string; value: number | string }[] = []
  const wanted = normalize(focused)
  const numeric = /^\d+$/.test(wanted)

  for (let i = 0; i < queue.length && results.length < MAX_CHOICES; i++) {
    const title = queueTrackTitle(queue[i])
    if (!title) continue

    if (includePosition) {
      const position = i + 1
      if (wanted) {
        const matches = numeric
          ? String(position).startsWith(wanted)
          : normalize(title).includes(wanted)
        if (!matches) continue
      }

      results.push({
        name: choiceLabel(`${position}. ${title}`),
        value: position
      })
      continue
    }

    if (wanted && !normalize(title).includes(wanted)) continue
    results.push({ name: choiceLabel(title), value: choiceValue(title) })
  }

  return results
}
