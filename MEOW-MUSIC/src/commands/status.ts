import { cpus, loadavg } from 'node:os'
import { Cooldown } from '@slipher/cooldown'
import {
  Command,
  type CommandContext,
  Container,
  Declare,
  MediaGallery,
  MediaGalleryItem,
  Middlewares,
  Section,
  Separator,
  Spacing,
  TextDisplay,
  Thumbnail
} from 'seyfert'
import { state } from '../shared/botState.ts'

const CPU_CACHE = {
  model: cpus()[0]?.model.replace(/®|™/g, '').trim().split('@') || [],
  cores: cpus().length,
  lastCheck: 0,
  loadAvg: [0, 0, 0]
}
const BANNER_CACHE = {
  url: null as string | null,
  lastFetch: 0,
  ttl: 7 * 24 * 60 * 60 * 1000 // 7 days
}

type StatusClientLike = CommandContext['client'] & {
  me?: {
    fetch?: () => Promise<{
      bannerURL?: (options?: { size?: number }) => string | null
    } | null>
  }
}

type NodeStatsLike = { players?: number; playingPlayers?: number }

function formatDates(totalSeconds: number): string {
  const SECONDS_IN_DAY = 86400
  const SECONDS_IN_HOUR = 3600
  const SECONDS_IN_MINUTE = 60

  if (totalSeconds >= SECONDS_IN_DAY) {
    const days = Math.floor(totalSeconds / SECONDS_IN_DAY)
    return `${days} day${days > 1 ? 's' : ''}`
  }
  if (totalSeconds >= SECONDS_IN_HOUR) {
    const hours = Math.floor(totalSeconds / SECONDS_IN_HOUR)
    return `${hours} hour${hours > 1 ? 's' : ''}`
  }
  if (totalSeconds >= SECONDS_IN_MINUTE) {
    const minutes = Math.floor(totalSeconds / SECONDS_IN_MINUTE)
    return `${minutes} minute${minutes > 1 ? 's' : ''}`
  }

  const seconds = Math.floor(totalSeconds)
  return `${seconds} second${seconds !== 1 ? 's' : ''}`
}

function formatMemoryUsage(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0

  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024
    i++
  }

  return `${bytes.toFixed(2)} ${units[i]}`
}

async function getBannerURL(client: StatusClientLike): Promise<string | null> {
  const now = Date.now()

  if (BANNER_CACHE.url && now - BANNER_CACHE.lastFetch < BANNER_CACHE.ttl) {
    return BANNER_CACHE.url
  }

  try {
    const user = await client.me?.fetch()
    const bannerURL = user?.bannerURL?.({ size: 4096 }) || null

    BANNER_CACHE.url = bannerURL
    BANNER_CACHE.lastFetch = now

    return bannerURL
  } catch (error) {
    console.error('Failed to fetch banner:', error)
    return BANNER_CACHE.url
  }
}

@Declare({
  name: 'status',
  description: 'status of the bot'
})
@Cooldown.user(1000 * 60, { uses: 2 })
@Middlewares(['cooldown'])
export default class statusCmds extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    const { client } = ctx
    if (!ctx.deferred) await ctx.deferReply()

    const now = Date.now()
    if (now - CPU_CACHE.lastCheck > 5000) {
      CPU_CACHE.loadAvg = loadavg()
      CPU_CACHE.lastCheck = now
    }

    const nodes = [...client.aqua.nodeMap.values()]

    const sortedNodes = [...nodes].sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1
      return (a.options?.name || '').localeCompare(b.options?.name || '')
    })

    const activeNode = sortedNodes.find((node) => node.connected)
    const stats = (activeNode?.stats || {}) as NodeStatsLike
    const { players: totalPlayers = 0, playingPlayers = 0 } = stats

    const guildCount = client.cache.guilds?.count() ?? 0
    const userCount = state.cachedUserCount

    const bannerURL = await getBannerURL(client as StatusClientLike)
    const nodeCount = sortedNodes.length
    const connectedNodes = sortedNodes.filter((node) => node.connected).length
    const nodeName = activeNode?.options?.name || 'No node'
    const nodeOnline = Boolean(activeNode?.connected)
    const avatar =
      client.me?.avatarURL?.({ extension: 'png', size: 256 }) ?? undefined

    const divider = () =>
      new Separator().setDivider(true).setSpacing(Spacing.Small)

    const header = avatar
      ? new Section()
          .addComponents(
            new TextDisplay().setContent(
              [
                `## 🐈 ${client.me?.username ?? 'MEOW MUSIC'}`,
                '-# A modern Discord music bot powered by NodeLink'
              ].join('\n')
            )
          )
          .setAccessory(new Thumbnail().setMedia(avatar))
      : new TextDisplay().setContent(
          [
            `## 🐈 ${client.me?.username ?? 'MEOW MUSIC'}`,
            '-# A modern Discord music bot powered by NodeLink'
          ].join('\n')
        )

    const components = [
      header,
      divider(),
      new TextDisplay().setContent(
        [
          '### 📊 Network',
          `\`🌐\` **Servers** · ${guildCount}`,
          `\`👥\` **Users** · ${userCount}`,
          `\`🎧\` **Players** · ${totalPlayers || client.aqua.players.size} active · ${playingPlayers || 0} playing`
        ].join('\n')
      ),
      divider(),
      new TextDisplay().setContent(
        [
          '### 🖥️ System',
          `\`💾\` **Memory** · ${formatMemoryUsage(process.memoryUsage().rss)}`,
          `\`⏳\` **Uptime** · ${formatDates(process.uptime())}`,
          `\`📡\` **Gateway** · ${client.gateway?.latency ?? 0} ms`
        ].join('\n')
      ),
      divider(),
      new TextDisplay().setContent(
        [
          '### 🛰️ NodeLink',
          `\`${nodeOnline ? '🟢' : '🔴'}\` **${nodeName}**`,
          `-# ${connectedNodes}/${nodeCount} node${nodeCount === 1 ? '' : 's'} connected`
        ].join('\n')
      ),
      divider(),
      new TextDisplay().setContent('-# 🐈 MEOW MUSIC · always in tune')
    ]

    if (bannerURL) {
      components.splice(
        components.length - 1,
        0,
        new MediaGallery().addItems(
          new MediaGalleryItem().setMedia(bannerURL)
        ) as never
      )
    }

    const container = new Container()
      .setColor(0x100e09)
      .addComponents(...(components as never[]))

    await ctx.editOrReply({
      components: [container],
      flags: 32768
    })
  }
}
