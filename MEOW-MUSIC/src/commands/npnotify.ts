import {
  Command,
  type CommandContext,
  createStringOption,
  Declare,
  Options
} from 'seyfert'
import {
  getNpNotifyEnabled,
  setNpNotifyEnabled
} from '../shared/nowPlayingNotify.ts'
import { safeDefer, scheduleResponseAutoDelete } from '../utils/interactions.ts'

const options = {
  state: createStringOption({
    description: 'Turn your now-playing ping on or off (omit to see status)',
    required: false,
    choices: [
      { name: 'On', value: 'on' },
      { name: 'Off', value: 'off' }
    ]
  })
}

@Declare({
  name: 'npnotify',
  description: 'Toggle the ping when your song starts playing.'
})
@Options(options)
export default class NpNotifyCommand extends Command {
  public override async run(ctx: CommandContext): Promise<void> {
    if (!(await safeDefer(ctx))) return

    const guildId = ctx.guildId
    if (!guildId) {
      await ctx.editOrReply({
        content: '❌ This command only works in a server.'
      })
      scheduleResponseAutoDelete(ctx)
      return
    }

    const userId = ctx.author.id
    const { state } = ctx.options as { state?: string }

    let enabled: boolean
    if (state === 'on' || state === 'off') {
      enabled = setNpNotifyEnabled(guildId, userId, state === 'on')
    } else {
      enabled = getNpNotifyEnabled(guildId, userId)
    }

    await ctx.editOrReply({
      content: enabled
        ? '🔔 Now-playing pings are **ON** for you in this server — I’ll ping you when your song starts.'
        : '🔕 Now-playing pings are **OFF** for you in this server.'
    })
    scheduleResponseAutoDelete(ctx)
  }
}
