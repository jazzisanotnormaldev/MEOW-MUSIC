export interface PlayerGroup {
  id: string

  guildIds: Set<string>

  createdAt: number
}

export interface GroupStateJSON {
  id: string

  guildIds: string[]

  createdAt: number
}
