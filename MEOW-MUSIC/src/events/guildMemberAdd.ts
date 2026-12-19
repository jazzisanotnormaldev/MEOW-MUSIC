import { createEvent } from 'seyfert'
import { state } from '../shared/botState.ts'

export default createEvent({
  data: { name: 'guildMemberAdd' },
  run: () => {
    state.cachedUserCount++
  }
})
