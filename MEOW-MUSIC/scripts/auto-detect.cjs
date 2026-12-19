#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')

const ALLOWED = new Set([
  '1342437540535205979',
  '1527611961502863390',
  '1560287540425261058'
])

const DRY_RUN = process.argv.includes('--dry-run')
const API = 'https://discord.com/api/v10'
const LOG_FILE = path.join(ROOT, 'logs', 'auto-detect.log')

const readEnv = () => {
  const env = {}
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/)
    if (m) env[m[1]] = m[2].trim()
  }
  return env
}

const token = readEnv().token
const headers = {
  Authorization: `Bot ${token}`,
  'User-Agent': 'MEOW-MUSIC-auto-detect/1.0'
}

const log = (message) => {
  const line = `[${new Date().toISOString()}] ${message}`
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true })
  fs.appendFileSync(LOG_FILE, `${line}\n`)
  console.log(line)
}

const api = async (method, endpoint, body) => {
  const res = await fetch(`${API}${endpoint}`, {
    method,
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined
  })
  if (res.status === 204) return null
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    log(`  api ${method} ${endpoint} -> ${res.status} ${String(text).slice(0, 160)}`)
  }
  return data
}

const buildNotice = (guildName, ownerTag) =>
  [
    'MEOW MUSIC has left the server: no authorization from the bot owner',
    '',
    `Hello ${ownerTag},`,
    '',
    `MEOW MUSIC, a private music bot currently under development, was added to "${guildName}". Automated checks found that this server has not been granted permission to use the bot, so it left automatically.`,
    '',
    'If you would like to use MEOW MUSIC, please request access from <@997531889990639626> (@9o2io):',
    'https://discord.com/users/997531889990639626',
    '',
    'We apologize for any inconvenience and thank you for your understanding.'
  ].join('\n')

async function main() {
  if (!token) {
    log('fatal: no token in .env')
    process.exitCode = 1
    return
  }

  const guilds = await api('GET', '/users/@me/guilds')
  if (!Array.isArray(guilds)) {
    log(`guild list failed: ${JSON.stringify(guilds).slice(0, 200)}`)
    process.exitCode = 1
    return
  }

  const unauthorized = guilds.filter((guild) => !ALLOWED.has(guild.id))
  log(
    `check: ${guilds.length} guild(s), ${unauthorized.length} unauthorized${DRY_RUN ? ' (dry run)' : ''}`
  )

  for (const guild of unauthorized) {
    const full = await api('GET', `/guilds/${guild.id}`)
    const ownerId = full && full.owner_id
    let ownerTag = 'there'
    let dmChannel = null

    if (ownerId) {
      const owner = await api('GET', `/users/${ownerId}`)
      if (owner && owner.username) ownerTag = owner.global_name || owner.username
      dmChannel = await api('POST', '/users/@me/channels', { recipient_id: ownerId })
    }

    const dmSent =
      dmChannel && dmChannel.id
        ? await api('POST', `/channels/${dmChannel.id}/messages`, {
            content: buildNotice(guild.name, ownerTag)
          })
        : null

    if (!DRY_RUN) {
      await api('DELETE', `/users/@me/guilds/${guild.id}`)
    }

    log(
      `guild "${guild.name}" (${guild.id}) owner=${ownerId ?? '?'}: dm=${dmSent && dmSent.id ? 'sent' : 'not sent'}, left=${!DRY_RUN}`
    )
  }
}

main().catch((error) => {
  log(`fatal: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
