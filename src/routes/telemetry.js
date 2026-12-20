import { Hono } from 'hono'
import { config } from '../config.js'

// Star Citizen telemetry from the launcher. A member who switched telemetry on has their
// launcher hand each line here, signed in as themselves; the Portal puts it in the guild's
// telemetry channel with the member's name under it. The channel's address (a webhook) is
// known to the Portal alone, so no launcher ever carries it.
export const telemetryRoutes = new Hono()

telemetryRoutes.use('*', async (c, next) => {
  if (!c.get('user')) return c.json({ error: 'sign in' }, 401)
  // Lines come from the launcher, never from a form on some other page.
  if (c.req.header('x-fg-launcher') !== '1') return c.json({ error: 'launcher only' }, 403)
  c.header('cache-control', 'no-store')
  await next()
})

const MAX_CHARS = 600
const MAX_LINES = 8
const DEFAULT_COLOR = 0x4a90d9

// What a launcher sent, made safe to show: no control characters, nothing that pings anyone,
// nothing that turns into a link, and no longer than a telemetry line ever is.
export function cleanLine(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/@/g, '@\u200b')
    .replace(/</g, '(').replace(/>/g, ')')
    .replace(/\]\(/g, '] (')
    .replace(/:\/\//g, ': //')
    .split('\n').map(line => line.trim()).filter(Boolean).slice(0, MAX_LINES).join('\n')
    .slice(0, MAX_CHARS)
}

export const cleanColor = color => (Number.isInteger(color) && color >= 0 && color <= 0xffffff ? color : DEFAULT_COLOR)

// A launcher sends a line every second and a half at its fastest, a handful at a time. More
// than that from one member is not a launcher.
const WINDOW_MS = 20_000
const WINDOW_MAX = 8
const recent = new Map()
export function allowed(id, now = Date.now()) {
  const times = (recent.get(id) ?? []).filter(t => now - t < WINDOW_MS)
  if (times.length >= WINDOW_MAX) {
    recent.set(id, times)
    return false
  }
  times.push(now)
  recent.set(id, times)
  if (recent.size > 5000) for (const [key, list] of recent) if (!list.some(t => now - t < WINDOW_MS)) recent.delete(key)
  return true
}

telemetryRoutes.post('/', async c => {
  const webhook = config.telemetry.webhookUrl
  if (!webhook) return c.json({ error: 'not set up' }, 503)
  let body
  try { body = await c.req.json() } catch { return c.json({ error: 'bad json' }, 400) }
  const description = cleanLine(body?.description)
  if (!description) return c.json({ error: 'nothing to post' }, 400)
  const user = c.get('user')
  if (!allowed(String(user.id))) return c.json({ error: 'too fast' }, 429)
  const name = cleanLine(String(user.name ?? '')).replace(/\n/g, ' ').slice(0, 64) || 'a guild member'
  const message = {
    username: 'Star Citizen Telemetry',
    embeds: [{
      description,
      color: cleanColor(body.color),
      footer: { text: `Star Citizen telemetry, shared by ${name} from the Fighters Guild Launcher` },
    }],
    allowed_mentions: { parse: [] },
  }
  let res
  try {
    res = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': config.userAgent },
      body: JSON.stringify(message),
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    // Not the error's own text: it can carry the address, which is a secret.
    console.error('[telemetry] the channel could not be reached')
    return c.json({ error: 'channel unreachable' }, 502)
  }
  if (res.status === 429) return c.json({ error: 'too fast' }, 429)
  if (!res.ok) {
    console.error(`[telemetry] the channel answered ${res.status}`)
    return c.json({ error: 'channel refused' }, 502)
  }
  return c.body(null, 204)
})
