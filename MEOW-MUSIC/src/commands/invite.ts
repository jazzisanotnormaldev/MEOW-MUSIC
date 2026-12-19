import { Command, type CommandContext, Container, Declare } from 'seyfert'
import { getInviteUrl, SUPPORT_SERVER_URL } from '../shared/constants.ts'
import { getContextLanguage } from '../utils/i18n.ts'
@Declare({
  name: 'invite',
  description: 'Invite MEOW MUSIC to your server.'
})
export default class iunvitecmds extends Command {
  public override async run(ctx: CommandContext) {
    const t = ctx.t.get(getContextLanguage(ctx))
    const inviteUrl = getInviteUrl()
    const description = String(t.invite.description ?? '').replaceAll(
      '{invite}',
      inviteUrl
    )
    const embedsv2 = new Container({
      components: [
        { type: 14, divider: true, spacing: 2 },
        {
          type: 10,
          content: description.trim()
        },
        { type: 14, divider: true, spacing: 2 },
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 5,
              label: 'Invite Me',
              url: inviteUrl
            },
            {
              type: 2,
              style: 5,
              label: t.invite.supportServer,
              emoji: { id: '1413636390415241298', name: 'website' },
              url: SUPPORT_SERVER_URL
            },
            {
              type: 2,
              style: 5,
              emoji: { id: '1413636321557217280', name: 'Discord' },
              label: 'Discord',
              url: SUPPORT_SERVER_URL
            }
          ]
        },
        { type: 14, divider: true, spacing: 2 }
      ]
    })

    await ctx.write({ components: [embedsv2], flags: 64 | 32768 })
  }
}
