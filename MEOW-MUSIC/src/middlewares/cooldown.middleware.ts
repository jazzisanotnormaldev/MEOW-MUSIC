import type { CooldownResult } from '@slipher/cooldown'
import { type AnyContext, createMiddleware, Formatter } from 'seyfert'
import { isSuperuser } from '../shared/permissions.ts'
import { scheduleResponseAutoDelete } from '../utils/interactions.ts'

export const cooldownMiddleware = createMiddleware<
  CooldownResult | undefined,
  AnyContext
>(async ({ context, next, stop }) => {
  const userId =
    (context as { author?: { id?: string } }).author?.id ??
    (context as { interaction?: { user?: { id?: string } } }).interaction?.user
      ?.id

  if (isSuperuser(userId)) return next(undefined)

  const result = await context.cooldown.consume()

  if (!result || result.allowed) return next(result)

  await context.write({
    content: `You're in cooldown, try again ${Formatter.timestamp(result.retryAfter)}`
  })
  scheduleResponseAutoDelete(context)
  stop()
})
