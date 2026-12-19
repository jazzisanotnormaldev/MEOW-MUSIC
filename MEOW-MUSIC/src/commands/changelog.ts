import { Cooldown } from '@slipher/cooldown'
import {
  ButtonStyle,
  Command,
  type CommandContext,
  Container,
  Declare,
  Embed,
  Middlewares
} from 'seyfert'
import { APP_VERSION, SUPPORT_SERVER_URL } from '../shared/constants.ts'
import type { InteractionLike } from '../shared/helperTypes.ts'
import { getContextLanguage } from '../utils/i18n.ts'
import { safeDefer } from '../utils/interactions.ts'

const GITHUB_REPO = process.env.GITHUB_REPO?.trim() || ''
const GITHUB_BASE = GITHUB_REPO ? `https://github.com/${GITHUB_REPO}` : ''

const CONFIG = {
  GITHUB: {
    API_URL: GITHUB_REPO
      ? `https://api.github.com/repos/${GITHUB_REPO}/commits?per_page=15`
      : '',
    REPO_URL: GITHUB_BASE || SUPPORT_SERVER_URL,
    COMMITS_URL: GITHUB_BASE
      ? `${GITHUB_BASE}/commits/main`
      : SUPPORT_SERVER_URL,
    ISSUES_URL: GITHUB_BASE ? `${GITHUB_BASE}/issues/new` : SUPPORT_SERVER_URL
  },
  BOT: {
    VERSION: APP_VERSION,
    DEVELOPER: 'MEOW MUSIC Team',
    RELEASE_NOTES: {
      version: APP_VERSION,
      date: '2026-12-15',
      summary: 'Smoother playback, smarter song picks, and Smart Radio.',
      highlights: [
        'Music keeps playing after bot restarts',
        'The right recording plays — fewer covers, live versions and music videos',
        'Smart Radio (/radio): start a station from a song, artist or playlist, then 👍/👎 to tune it',
        'Autoplay no longer loops the same few songs'
      ],
      added: [
        '!jump — jump to a queue position or song by name',
        '!movehere — pull the bot into your voice channel'
      ],
      changed: [
        'Short replies from buttons and commands now delete themselves after a few seconds',
        '/global (owner only): play, pause, skip, stop, leave and more in other servers — by options or dropdown panel',
        'Get pinged when your song starts playing — turn it off anytime with /npnotify'
      ],
      fixed: [
        'Music going silent after restarts',
        'Now-playing card disappearing after restarts',
        'Seek skipping to the next song',
        'Wrong songs and music videos in autoplay'
      ],
      removed: ['Restart notice in channels — the bot now returns silently']
    } as ReleaseNotes
  },
  COLORS: {
    PRIMARY: 0,
    ERROR: 0xff5252
  },
  DISPLAY: {
    COMMIT_MESSAGE_MAX_LENGTH: 77 // Optimized for ...
  }
} as const

const COMMIT_TYPE_REGEX = /^([a-z]+)(?:\([^)]+\))?:\s*/i
const COMMIT_MESSAGE_CLEAN_REGEX = /^\w+(?:\([^)]+\))?:\s*/

interface GithubCommit {
  sha: string
  html_url: string
  commit: {
    message: string
    author: {
      name: string
      date: string
    }
  }
}

interface ReleaseNotes {
  version: string
  date: string
  summary: string
  highlights: string[]
  added: string[]
  changed: string[]
  fixed: string[]
  removed: string[]
}

type ChangelogTextLike = {
  invite?: {
    github?: unknown
    supportServer?: unknown
  }
  common?: {
    next?: unknown
    unknown?: unknown
  }
  errors?: {
    general?: unknown
    commandError?: unknown
  }
  github?: {
    title?: unknown
    label?: unknown
  }
  supportServer?: {
    title?: unknown
    label?: unknown
  }
  changelog?: unknown
  commits?: unknown
}

type ChangelogInteractionLike = InteractionLike & {
  client: CommandContext['client']
  deferUpdate?: () => Promise<unknown>
  editOrReply: (payload: {
    components: Container[]
    flags: number
  }) => Promise<unknown>
}

type ChangelogMessageLike = {
  edit: (payload: { components: [] }) => Promise<unknown>
  createComponentCollector: (options: {
    filter: (i: { user: { id: string } }) => boolean
    idle: number
    onStop: () => void
  }) => {
    run: (
      customId: string,
      handler: (interaction: ChangelogInteractionLike) => Promise<void>
    ) => void
  }
}

type PageContextLike = {
  client: CommandContext['client']
}

const isAbortError = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'name' in error &&
  (error as { name?: unknown }).name === 'AbortError'

function asText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

async function fetchCommits(): Promise<Record<string, unknown>[]> {
  if (!CONFIG.GITHUB.API_URL) return []
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 4000) // Reduced timeout

  try {
    const response = await fetch(CONFIG.GITHUB.API_URL, {
      headers: {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'Meow-Music-Bot'
      },
      signal: controller.signal
    })

    clearTimeout(timeoutId)

    if (!response.ok) {
      throw new Error(`API Error: ${response.status}`)
    }

    return (await response.json()) as Record<string, unknown>[]
  } catch (error: unknown) {
    clearTimeout(timeoutId)
    if (isAbortError(error)) {
      throw new Error('Request timeout')
    }
    throw error
  }
}

function formatCommitMessage(message: string): string {
  if (!message?.trim()) return 'No message'

  const cleanMessage = message.replace(COMMIT_MESSAGE_CLEAN_REGEX, '')
  const typeMatch = COMMIT_TYPE_REGEX.exec(message)

  const truncated =
    cleanMessage.length > CONFIG.DISPLAY.COMMIT_MESSAGE_MAX_LENGTH
      ? `${cleanMessage.slice(0, CONFIG.DISPLAY.COMMIT_MESSAGE_MAX_LENGTH)}...`
      : cleanMessage

  return typeMatch?.[1]
    ? `\`${typeMatch[1].toUpperCase()}\` ${truncated}`
    : truncated
}

function createBulletList(items: string[]): string {
  return items.map((item) => `- ${item}`).join('\n')
}

function createReleaseBlock(
  title: string,
  items: string[]
): { type: 10; content: string } {
  return {
    type: 10,
    content: `### ${title}\n${createBulletList(items)}`
  }
}

function createChangelogPage(
  ctx: PageContextLike,
  thele: ChangelogTextLike,
  currentPage: 'changelog' | 'commits' = 'changelog'
): Container {
  const notes = CONFIG.BOT.RELEASE_NOTES
  const navigationButtons = createNavigationButtons(currentPage, thele)
  const githubLabel = asText(thele?.invite?.github, 'GitHub')
  const supportLabel = asText(thele?.invite?.supportServer, 'Support')
  const heroContent = [
    `## [${notes.version}] - ${notes.date}`,
    notes.summary
  ].join('\n')
  const highlightsContent = `**Highlights**\n${createBulletList(notes.highlights)}`

  return new Container({
    components: [
      {
        type: 10,
        content: `### MEOW MUSIC v${CONFIG.BOT.VERSION} - Changelog`
      },
      { type: 14, divider: true, spacing: 2 },
      {
        type: 9,
        components: [
          {
            type: 10,
            content: heroContent
          },
          {
            type: 10,
            content: highlightsContent
          }
        ],
        accessory: {
          type: 11,
          media: { url: ctx.client.me.avatarURL({ extension: 'webp' }) || '' }
        }
      },
      ...(
        [
          ['Added', notes.added],
          ['Changed', notes.changed],
          ['Fixed', notes.fixed],
          ['Removed', notes.removed]
        ] as const
      )
        .filter(([, items]) => items.length > 0)
        .flatMap(([title, items]) => [
          { type: 14 as const, divider: true as const, spacing: 1 as const },
          createReleaseBlock(title, [...items])
        ]),
      { type: 14, divider: true, spacing: 2 },
      {
        type: 1,
        components: [
          {
            type: 2,
            label: githubLabel,
            style: 5,
            url: CONFIG.GITHUB.REPO_URL
          },
          {
            type: 2,
            label: supportLabel,
            style: 5,
            url: CONFIG.GITHUB.ISSUES_URL
          }
        ]
      },
      { type: 14, divider: true, spacing: 2 },
      navigationButtons
    ]
  })
}

function createCommitsPage(
  ctx: PageContextLike,
  commits: GithubCommit[],
  thele: ChangelogTextLike,
  currentPage: 'changelog' | 'commits' = 'commits'
): Container {
  const githubLabel = asText(thele?.invite?.github, 'GitHub')
  const nextLabel = asText(thele?.common?.next, 'More')
  const supportLabel = asText(thele?.invite?.supportServer, 'Support')
  const commitsText = commits.length
    ? commits
        .map((commit) => {
          const shortSha = commit.sha.slice(0, 7)
          const message = formatCommitMessage(commit.commit.message)
          const timestamp = Math.floor(
            new Date(commit.commit.author.date).getTime() / 1000
          )
          return `> [\`${shortSha}\`](${commit.html_url}) ${message} by **${commit.commit.author.name}** <t:${timestamp}:R>`
        })
        .join('\n')
    : 'No repository configured. Set `GITHUB_REPO` in `.env` to show commits.'

  const description = `## Recent Commits\n${commitsText}`
  const navigationButtons = createNavigationButtons(currentPage, thele)

  return new Container({
    components: [
      {
        type: 10,
        content: `### MEOW MUSIC v${CONFIG.BOT.VERSION} - Commits`
      },
      { type: 14, divider: true, spacing: 2 },
      {
        type: 9,
        components: [
          {
            type: 10,
            content: description
          }
        ],
        accessory: {
          type: 11,
          media: { url: ctx.client.me.avatarURL({ extension: 'webp' }) || '' }
        }
      },
      { type: 14, divider: true, spacing: 2 },
      {
        type: 1,
        components: [
          {
            type: 2,
            label: githubLabel,
            style: 5,
            url: CONFIG.GITHUB.REPO_URL
          },
          {
            type: 2,
            label: nextLabel,
            style: 5,
            url: CONFIG.GITHUB.COMMITS_URL
          },
          {
            type: 2,
            label: supportLabel,
            style: 5,
            url: CONFIG.GITHUB.ISSUES_URL
          }
        ]
      },
      { type: 14, divider: true, spacing: 2 },
      navigationButtons
    ]
  })
}

function createNavigationButtons(
  currentPage: 'changelog' | 'commits',
  thele: ChangelogTextLike
) {
  const changelog = asText(thele?.changelog, 'Changelog')
  const commits = asText(thele?.commits, 'Commits')

  return {
    type: 1,
    components: [
      {
        type: 2,
        custom_id: 'ignore_changelog_page',
        label: changelog,
        style:
          currentPage === 'changelog'
            ? ButtonStyle.Primary
            : ButtonStyle.Secondary,
        disabled: currentPage === 'changelog'
      },
      {
        type: 2,
        custom_id: 'ignore_commits_page',
        label: commits,
        style:
          currentPage === 'commits'
            ? ButtonStyle.Primary
            : ButtonStyle.Secondary,
        disabled: currentPage === 'commits'
      }
    ]
  }
}

@Declare({
  name: 'changelog',
  description: 'View MEOW MUSIC release notes and recent commits.'
})
@Cooldown.user(60000, { uses: 2 })
@Middlewares(['cooldown'])
export default class Changelog extends Command {
  private activeCollectors = new WeakSet<object>()

  public override async run(ctx: CommandContext): Promise<void> {
    const lang = getContextLanguage(ctx)
    const thele = ctx.t.get(lang) as unknown as ChangelogTextLike

    try {
      if (!(await safeDefer(ctx, true))) return

      const commits = await fetchCommits()

      const changelogContainer = createChangelogPage(ctx, thele, 'changelog')

      const message = await ctx.editOrReply(
        {
          components: [changelogContainer],
          flags: 64 | 32768
        },
        true
      )

      this.setupNavigationHandler(
        message as unknown as ChangelogMessageLike,
        ctx,
        commits as unknown as GithubCommit[],
        thele
      )
    } catch (error) {
      console.error('Changelog error:', error)

      const errorEmbed = new Embed()
        .setColor(CONFIG.COLORS.ERROR)
        .setTitle(asText(thele?.errors?.general, 'Error'))
        .setDescription(
          `${asText(thele?.errors?.commandError, 'An error occurred.')}\n\`\`\`\n${(error as Error).message || asText(thele?.common?.unknown, 'Unknown')}\n\`\`\``
        )
        .addFields([
          {
            name: asText(thele?.github?.title, 'GitHub'),
            value: `[${asText(thele?.github?.label, 'Repository')}](${CONFIG.GITHUB.REPO_URL})`,
            inline: true
          },
          {
            name: asText(thele?.supportServer?.title, 'Support'),
            value: `[${asText(thele?.supportServer?.label, 'Open Issue')}](${CONFIG.GITHUB.ISSUES_URL})`,
            inline: true
          }
        ])
        .setFooter({
          text: `Made by ${CONFIG.BOT.DEVELOPER}`,
          iconUrl: ctx.client.me.avatarURL() || ''
        })

      await ctx.editOrReply({
        embeds: [errorEmbed as unknown as Embed]
      })
    }
  }

  private setupNavigationHandler(
    message: ChangelogMessageLike,
    ctx: CommandContext,
    commits: GithubCommit[],
    thele: ChangelogTextLike
  ): void {
    const collector = message.createComponentCollector({
      filter: (i: { user: { id: string } }) =>
        i.user.id === ctx.interaction.user.id,
      idle: 300000, // 5 minutes timeout
      onStop: () => {
        this.activeCollectors.delete(collector)
        message.edit({ components: [] }).catch(() => {})
      }
    })

    this.activeCollectors.add(collector)

    collector.run(
      'ignore_changelog_page',
      async (interaction: ChangelogInteractionLike) => {
        try {
          await interaction.deferUpdate?.()
          const changelogContainer = createChangelogPage(
            interaction,
            thele,
            'changelog'
          )

          await interaction.editOrReply({
            components: [changelogContainer],
            flags: 64 | 32768
          })
        } catch (error) {
          console.error('Navigation error:', error)
        }
      }
    )

    collector.run(
      'ignore_commits_page',
      async (interaction: ChangelogInteractionLike) => {
        try {
          await interaction.deferUpdate?.()
          const commitsContainer = createCommitsPage(
            interaction,
            commits,
            thele,
            'commits'
          )

          await interaction.editOrReply({
            components: [commitsContainer],
            flags: 64 | 32768
          })
        } catch (error) {
          console.error('Navigation error:', error)
        }
      }
    )
  }
}
