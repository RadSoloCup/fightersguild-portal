import { Hono } from 'hono'
import { many } from '../db.js'
import { avatarUrl } from '../lib/html.js'
import { colorOf } from '../lib/membercolor.js'
import { setPosition, clearPosition, listPositions, TTL_MS, setRally, clearRally, listRallies } from '../lib/starmap.js'
import { addPin, removePin, listPins, MAX_PINS_EACH } from '../lib/pins.js'
import { setBeacon, clearBeacon, listBeacons } from '../lib/beacons.js'

// The guild star map, for the launcher: signed-in guild members only (the same session as
// the rest of the portal). These answer in JSON, so they sit ahead of the sign-in page.
export const starmapRoutes = new Hono()

starmapRoutes.use('*', async (c, next) => {
  if (!c.get('user')) return c.json({ error: 'sign in' }, 401)
  // Changes come from the launcher, never from a form on some other page.
  if (c.req.method !== 'GET' && c.req.header('x-fg-launcher') !== '1') return c.json({ error: 'launcher only' }, 403)
  c.header('cache-control', 'no-store')
  await next()
})

// Who is where. Names, pictures and colours come from the portal's own member list, never from a report.
starmapRoutes.get('/', async c => {
  const positions = listPositions()
  const marked = listRallies()
  const calls = listBeacons()
  const ids = [...new Set([...positions, ...marked, ...calls].map(p => p.id))]
  const rows = ids.length
    ? await many('SELECT id, username, global_name, avatar FROM users WHERE id = ANY($1::text[]) AND revoked_at IS NULL', [ids])
    : []
  const members = new Map(rows.map(r => [String(r.id), r]))
  const pilots = positions.filter(p => members.has(p.id)).map(p => {
    const m = members.get(p.id)
    return { ...p, name: m.global_name || m.username, avatar: avatarUrl(m, 64), color: colorOf(m.id) }
  })
  const rallies = marked.filter(r => members.has(r.id)).map(r => {
    const m = members.get(r.id)
    return { ...r, name: m.global_name || m.username, color: colorOf(m.id) }
  })
  // Pins: the spots members marked, each in its owner's colour. `mine` can be taken off by
  // the member asking (their own, or any of them for an admin).
  const user = c.get('user')
  const now = Date.now()
  const pins = (await listPins()).map(p => ({
    id: String(p.id), by: String(p.user_id), name: p.global_name || p.username, color: colorOf(p.user_id),
    sys: p.sys, body: p.body, x: Number(p.x), y: Number(p.y), near: p.near, label: p.label,
    age: Math.max(0, Math.round((now - new Date(p.created_at).getTime()) / 1000)),
    mine: String(p.user_id) === String(user.id), removable: String(p.user_id) === String(user.id) || !!user.admin,
  }))
  // Rescue beacons: who calls for help, where, and their nine lines. `removable`: the member
  // asking may cancel it (their own, or any of them for an admin).
  const beacons = calls.filter(b => members.has(b.id)).map(b => {
    const m = members.get(b.id)
    const mine = b.id === String(user.id)
    return { ...b, name: m.global_name || m.username, mine, removable: mine || !!user.admin }
  })
  return c.json({ you: String(user.id), ttl: TTL_MS / 1000, pilots, ops: await operations(), rallies, pins, beacons })
})

// A pin: a spot a member marks on the maps, with a few words. Kept until it is taken off.
starmapRoutes.post('/pins', async c => {
  let body
  try { body = await c.req.json() } catch { return c.json({ error: 'bad json' }, 400) }
  const result = await addPin(c.get('user').id, body)
  if (result === 'bad') return c.json({ error: 'bad' }, 400)
  if (result === 'full') return c.json({ error: 'full', max: MAX_PINS_EACH }, 409)
  return c.json(result, 201)
})

starmapRoutes.delete('/pins/:id', async c => {
  const gone = await removePin(c.req.param('id'), c.get('user'))
  return gone ? c.body(null, 204) : c.json({ error: 'not yours or not there' }, 404)
})

// A rescue beacon: a spot a member marks when they need a medic or a pick-up, with a
// nine-line request. One each; a new one replaces the old. Gone after two hours.
starmapRoutes.put('/beacon', async c => {
  let body
  try { body = await c.req.json() } catch { return c.json({ error: 'bad json' }, 400) }
  const result = setBeacon(c.get('user').id, body)
  if (result === 'ok') return c.body(null, 204)
  return c.json({ error: result }, result === 'full' ? 503 : 400)
})

// Cancel one: the member's own (no id), or the one of the member named (its owner, or an admin).
starmapRoutes.delete('/beacon/:id?', c => {
  const user = c.get('user')
  const gone = clearBeacon(c.req.param('id') || user.id, user)
  return gone ? c.body(null, 204) : c.json({ error: 'not yours or not there' }, 404)
})

// A member's rally point: a place they mark for the guild to gather at. One each.
starmapRoutes.put('/rally', async c => {
  let body
  try { body = await c.req.json() } catch { return c.json({ error: 'bad json' }, 400) }
  const result = setRally(c.get('user').id, body)
  if (result === 'ok') return c.body(null, 204)
  return c.json({ error: result }, result === 'full' ? 503 : 400)
})

starmapRoutes.delete('/rally', c => {
  clearRally(c.get('user').id)
  return c.body(null, 204)
})

const cut = (text, max) => String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
const when = date => (date ? new Date(date).getTime() : null)

// What the guild has planned: the events still to come and the open missions, each with the
// place its author wrote for it (an event's location, a mission's meet-up point). The map
// looks that place up by name; one it does not know is still listed beside the map.
async function operations() {
  const events = await many(`
    SELECT e.id, e.title, e.location, e.starts_at, e.creator_id, u.username, u.global_name
    FROM events e JOIN users u ON u.id = e.creator_id
    WHERE e.cancelled = FALSE AND COALESCE(e.ends_at, e.starts_at + interval '3 hours') > now()
    ORDER BY e.starts_at
    LIMIT 20`)
  const missions = await many(`
    SELECT m.id, m.title, m.meetup, m.objective, m.launch_at, m.creator_id, u.username, u.global_name
    FROM missions m JOIN users u ON u.id = m.creator_id
    WHERE m.status = 'open'
    ORDER BY m.launch_at NULLS LAST, m.created_at DESC
    LIMIT 30`)
  const by = row => ({ by: cut(row.global_name || row.username, 60), color: colorOf(row.creator_id) })
  return [
    ...events.map(e => ({ kind: 'event', id: String(e.id), title: cut(e.title, 100), place: cut(e.location, 120), about: '', at: when(e.starts_at), ...by(e) })),
    ...missions.map(m => ({ kind: 'mission', id: String(m.id), title: cut(m.title, 100), place: cut(m.meetup, 120), about: cut(m.objective, 200), at: when(m.launch_at), ...by(m) })),
  ]
}

starmapRoutes.put('/me', async c => {
  let body
  try { body = await c.req.json() } catch { return c.json({ error: 'bad json' }, 400) }
  const result = setPosition(c.get('user').id, body)
  if (result === 'ok') return c.body(null, 204)
  return c.json({ error: result }, result === 'fast' ? 429 : result === 'full' ? 503 : 400)
})

starmapRoutes.delete('/me', c => {
  clearPosition(c.get('user').id)
  return c.body(null, 204)
})
