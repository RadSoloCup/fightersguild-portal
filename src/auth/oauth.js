import { createHash, randomBytes } from 'node:crypto'
import { config } from '../config.js'

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function pkcePair() {
  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export function randomState() {
  return b64url(randomBytes(16))
}

// Browser-facing authorize URL. `prompt` = 'none' for a silent re-auth attempt.
export function authorizeUrl({ state, challenge, prompt }) {
  const u = new URL(`${config.fluxerPublic}/api/v1/oauth2/authorize`)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', config.oauth.clientId)
  u.searchParams.set('redirect_uri', config.oauth.redirectUri)
  u.searchParams.set('scope', config.oauth.scope)
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  if (prompt) u.searchParams.set('prompt', prompt)
  return u.toString()
}

async function tokenRequest(form) {
  const res = await fetch(`${config.fluxerApiInternal}/oauth2/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': config.userAgent,
      accept: 'application/json',
    },
    body: new URLSearchParams({
      client_id: config.oauth.clientId,
      client_secret: config.oauth.clientSecret,
      ...form,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`token ${form.grant_type} → ${res.status} ${text.slice(0, 300)}`)
  return JSON.parse(text) // { access_token, token_type, expires_in, refresh_token, scope }
}

export function exchangeCode({ code, verifier }) {
  return tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.oauth.redirectUri,
    code_verifier: verifier,
  })
}

export function refresh(refreshToken) {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })
}

async function bearerGet(path, accessToken) {
  const res = await fetch(`${config.fluxerApiInternal}${path}`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      'user-agent': config.userAgent,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`)
  return res.json()
}

// { sub, id, username, discriminator, global_name, avatar, email }
export function userinfo(accessToken) {
  return bearerGet('/oauth2/userinfo', accessToken)
}

export async function isGuildMember(accessToken) {
  const guilds = await bearerGet('/users/@me/guilds', accessToken)
  return Array.isArray(guilds) && guilds.some(g => g.id === config.guildId)
}

const STAFF_FLAG = 1 // the chat server's public "Staff" badge
const ADMINISTRATOR = 8n // a server role's "Administrator" permission

async function botGet(path) {
  const res = await fetch(`${config.fluxerApiInternal}${path}`, {
    headers: { authorization: `Bot ${config.bot.token}`, 'user-agent': config.userAgent, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  return res
}

// The guild's owner and the roles that carry Administrator: read with the bot, kept five minutes.
let guildFacts = null
async function guildByBot() {
  if (guildFacts && Date.now() - guildFacts.at < 5 * 60_000) return guildFacts
  try {
    const res = await botGet(`/guilds/${config.guildId}`)
    if (!res.ok) return null
    const guild = await res.json()
    const adminRoles = new Set((guild.roles ?? []).filter(r => {
      try { return (BigInt(r.permissions) & ADMINISTRATOR) !== 0n } catch { return false }
    }).map(r => String(r.id)))
    guildFacts = { at: Date.now(), owner: String(guild.owner_id ?? ''), adminRoles }
    return guildFacts
  } catch {
    return null
  }
}

/**
 * What the Portal's own bot can tell about someone, without their sign-in: whether they are in
 * the guild, and whether the chat server makes them an admin (its owner, the Staff badge, or a
 * server role with the Administrator permission). The chat server's own admin rights (its
 * admin panel's ACLs) are hidden from apps on purpose, so they cannot be read here.
 *
 * Gives { member: true, chatAdmin: true | false | null }, { member: false }, or null when it
 * cannot be told (no bot, or the chat server did not say). chatAdmin is null when only the
 * role part could not be read: "not known", never "no".
 */
export async function memberByBot(userId) {
  if (!config.bot.token) return null
  try {
    const res = await botGet(`/guilds/${config.guildId}/members/${userId}`)
    if (res.status === 404) return { member: false }
    if (!res.ok) return null
    const member = await res.json()
    if (((member.user?.flags ?? 0) & STAFF_FLAG) !== 0) return { member: true, chatAdmin: true }
    const guild = await guildByBot()
    if (!guild) return { member: true, chatAdmin: null }
    const roles = Array.isArray(member.roles) ? member.roles.map(String) : []
    return { member: true, chatAdmin: guild.owner === String(userId) || roles.some(id => guild.adminRoles.has(id)) }
  } catch {
    return null
  }
}

export function forgetGuildFactsForTest() { guildFacts = null }

export async function revoke(token) {
  try {
    await fetch(`${config.fluxerApiInternal}/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': config.userAgent },
      body: new URLSearchParams({
        token,
        client_id: config.oauth.clientId,
        client_secret: config.oauth.clientSecret,
      }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {}
}
