import { type Client, PresenceUpdateStatus } from 'seyfert'
import { state } from './botState.ts'
import { APP_VERSION } from './constants.ts'

const STREAM_URL = 'https://www.twitch.tv/meowmusic'

const COUNT_CACHE_TTL = 300_000

const PRESENCE_ACTIVITIES = Object.freeze([
  {
    name: `ꕤ MEOW MUSIC ${APP_VERSION} ꕤ`,
    type: 1,
    url: STREAM_URL
  },
  {
    name: '{users} users',
    type: 1,
    url: STREAM_URL
  },
  {
    name: '{guilds} servers',
    type: 1,
    url: STREAM_URL
  }
])

export const updatePresence = (clientInstance: Client) => {
  if (state.presenceInterval) clearInterval(state.presenceInterval)

  let activityIndex = 0

  const update = () => {
    if (!clientInstance.me?.id) return

    const now = Date.now()
    if (now - state.lastCountUpdate > COUNT_CACHE_TTL) {
      const guildCount = clientInstance.cache.guilds?.count()
      if (typeof guildCount === 'number') state.cachedGuildCount = guildCount
      const allGuilds = clientInstance.cache.guilds?.values() ?? []
      state.cachedUserCount = (
        allGuilds as Array<{ memberCount?: number }>
      ).reduce(
        (sum: number, g: { memberCount?: number }) =>
          sum + (g.memberCount ?? 0),
        0
      )
      state.lastCountUpdate = now
    }

    const currentActivity = PRESENCE_ACTIVITIES[activityIndex]
    activityIndex = (activityIndex + 1) % PRESENCE_ACTIVITIES.length
    if (!currentActivity) return
    const activityName = currentActivity.name
      .replace('{users}', String(state.cachedUserCount))
      .replace('{guilds}', String(state.cachedGuildCount))

    clientInstance.gateway?.setPresence({
      activities: [{ ...currentActivity, name: activityName }],
      status: PresenceUpdateStatus.Online,
      since: 0,
      afk: false
    })
  }

  update()
  const timer = setInterval(update, 60_000)

  if (timer.unref) timer.unref()
  state.presenceInterval = timer as unknown as NodeJS.Timeout
}
