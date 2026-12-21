import { one, many } from '../db.js'

// Pins on the launcher's star maps: a member marks a spot (anywhere: open space, a station, a
// point on a planet's surface) with a few words, and the whole guild sees it on their maps in
// that member's colour. Unlike positions and rally points, pins are kept (in the database)
// until their owner, or an admin, takes them off.

export const MAX_PINS_EACH = 40
export const MAX_PINS = 1000
const REACH = 100_000 // far beyond any coordinate the maps use

const key = value => (typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) : '')
const text = (value, max) => (typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '')
const round = n => Math.round(n * 10_000) / 10_000

/** What a launcher sent for a pin, cut to what a pin is. Null when it is not one. */
export function cleanPin(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const { x, y } = body
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  if (Math.abs(x) > REACH || Math.abs(y) > REACH) return null
  const pin = { sys: key(body.sys), body: key(body.body), x: round(x), y: round(y), near: text(body.near, 80), label: text(body.label, 60) }
  return pin.sys && pin.label ? pin : null
}

/** A new pin of this member's. Gives its id, or says why not: 'bad' or 'full'. */
export async function addPin(userId, body) {
  const pin = cleanPin(body)
  if (!pin) return 'bad'
  const have = await one('SELECT count(*) FILTER (WHERE user_id = $1) AS own, count(*) AS total FROM map_pins', [userId])
  if (Number(have?.own ?? 0) >= MAX_PINS_EACH || Number(have?.total ?? 0) >= MAX_PINS) return 'full'
  const row = await one(
    'INSERT INTO map_pins (user_id, sys, body, x, y, near, label) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    [userId, pin.sys, pin.body, pin.x, pin.y, pin.near, pin.label],
  )
  return { id: String(row.id) }
}

/** Takes a pin off: its owner can, and an admin can take off anyone's. True when one went. */
export async function removePin(id, user) {
  if (!/^\d{1,18}$/.test(String(id))) return false
  const row = await one('DELETE FROM map_pins WHERE id = $1 AND (user_id = $2 OR $3) RETURNING id', [String(id), user.id, !!user.admin])
  return !!row
}

/** Every pin of the members who still have access, oldest first. */
export function listPins() {
  return many(`
    SELECT p.id, p.user_id, p.sys, p.body, p.x, p.y, p.near, p.label, p.created_at, u.username, u.global_name
    FROM map_pins p JOIN users u ON u.id = p.user_id
    WHERE u.revoked_at IS NULL
    ORDER BY p.created_at, p.id
    LIMIT ${MAX_PINS}`)
}
