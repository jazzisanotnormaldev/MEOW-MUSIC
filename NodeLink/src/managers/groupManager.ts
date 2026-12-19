import type {
  GroupStateJSON,
  PlayerGroup
} from '../typings/playback/group.types.ts'
import { logger } from '../utils.ts'

export default class GroupManager {
  private readonly groups: Map<string, PlayerGroup> = new Map()

  create(id: string, guildIds: string[] = []): PlayerGroup {
    if (this.groups.has(id)) {
      throw new Error(`Group '${id}' already exists`)
    }

    const group: PlayerGroup = {
      id,
      guildIds: new Set(guildIds),
      createdAt: Date.now()
    }

    this.groups.set(id, group)

    logger(
      'debug',
      'GroupManager',
      `Group '${id}' created with ${guildIds.length} player(s)`
    )

    return group
  }

  get(id: string): PlayerGroup | undefined {
    return this.groups.get(id)
  }

  has(id: string): boolean {
    return this.groups.has(id)
  }

  delete(id: string): boolean {
    const existed = this.groups.delete(id)

    if (existed) {
      logger('debug', 'GroupManager', `Group '${id}' deleted`)
    }

    return existed
  }

  addPlayer(groupId: string, guildId: string): void {
    const group = this.groups.get(groupId)
    if (!group) throw new Error(`Group '${groupId}' not found`)

    group.guildIds.add(guildId)

    logger(
      'debug',
      'GroupManager',
      `Added guild ${guildId} to group '${groupId}' (${group.guildIds.size} member(s))`
    )
  }

  removePlayer(groupId: string, guildId: string): void {
    const group = this.groups.get(groupId)
    if (!group) throw new Error(`Group '${groupId}' not found`)

    group.guildIds.delete(guildId)

    logger(
      'debug',
      'GroupManager',
      `Removed guild ${guildId} from group '${groupId}' (${group.guildIds.size} member(s))`
    )
  }

  getGuildIds(groupId: string): string[] {
    const group = this.groups.get(groupId)
    return group ? Array.from(group.guildIds) : []
  }

  list(): GroupStateJSON[] {
    return Array.from(this.groups.values()).map((g) => this._toJSON(g))
  }

  toJSON(groupId: string): GroupStateJSON | null {
    const group = this.groups.get(groupId)
    return group ? this._toJSON(group) : null
  }

  destroy(): void {
    this.groups.clear()
  }

  get size(): number {
    return this.groups.size
  }

  private _toJSON(group: PlayerGroup): GroupStateJSON {
    return {
      id: group.id,
      guildIds: Array.from(group.guildIds),
      createdAt: group.createdAt
    }
  }
}
