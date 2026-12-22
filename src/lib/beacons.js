// Rescue beacons on the launcher's star maps: a member who needs a medic or a pick-up marks
// the spot (anywhere a pin can go) and fills in a nine-line request, the way a medevac is
// called in, cut to what matters in Star Citizen. The whole guild sees it on their maps
// until it is cancelled or runs out.
//
// One beacon a member, held in memory only (like positions and rally points): a call for
// help is a matter of minutes, not of days. It is gone after two hours, when its owner or
// an admin cancels it, and when the portal restarts.

export const BEACON_TTL_MS = 2 * 3_600_000
const MAX_BEACONS = 100
const REACH = 100_000 // far beyond any coordinate the maps use

const beacons = new Map() // user id -> { sys, body, x, y, near, lines, at }

export const SECURITY = ['none', 'possible', 'area', 'escort']
export const STATUS = ['guild', 'allied', 'civilian', 'unknown', 'crimestat']

const key = value => (typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) : '')
const text = (value, max) => (typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '')
const count = n => (Number.isInteger(n) && n >= 0 ? Math.min(n, 99) : 0)
const round = n => Math.round(n * 10_000) / 10_000

// The nine lines, as the launcher's form has them:
//   1 location   the beacon's own spot, plus `detail` (which building, which floor)
//   2 contact    who to call and on what
//   3 patients   how many by urgency: urgent, priority, routine
//   4 equipment  what to bring
//   5 patients   how many are downed, how many can walk
//   6 security   none | possible | area | escort
//   7 marking    how the spot is marked
//   8 status     guild | allied | civilian | unknown | crimestat
//   9 hazards    what the place does to people
export function cleanLines(lines) {
  const l = lines && typeof lines === 'object' && !Array.isArray(lines) ? lines : {}
  return {
    detail: text(l.detail, 120),
    contact: text(l.contact, 80),
    urgent: count(l.urgent),
    priority: count(l.priority),
    routine: count(l.routine),
    equipment: text(l.equipment, 120),
    downed: count(l.downed),
    walking: count(l.walking),
    security: SECURITY.includes(l.security) ? l.security : 'none',
    marking: text(l.marking, 80),
    status: STATUS.includes(l.status) ? l.status : 'unknown',
    hazards: text(l.hazards, 120),
  }
}

/** What a launcher sent for a beacon, cut to what a beacon is. Null when it is not one. */
export function cleanBeacon(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const { x, y } = body
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  if (Math.abs(x) > REACH || Math.abs(y) > REACH) return null
  const beacon = { sys: key(body.sys), body: key(body.body), x: round(x), y: round(y), near: text(body.near, 80), lines: cleanLines(body.lines) }
  return beacon.sys ? beacon : null
}

function sweep(now) {
  for (const [id, b] of beacons) if (now - b.at > BEACON_TTL_MS) beacons.delete(id)
}

/** One beacon a member: a new one replaces the old. 'ok', 'bad' or 'full'. */
export function setBeacon(userId, body, now = Date.now()) {
  const clean = cleanBeacon(body)
  if (!clean) return 'bad'
  const id = String(userId)
  sweep(now)
  if (!beacons.has(id) && beacons.size >= MAX_BEACONS) return 'full'
  beacons.set(id, { ...clean, at: now })
  return 'ok'
}

/** Cancels the beacon of `ownerId`: its owner can, and an admin can cancel anyone's. True when one went. */
export function clearBeacon(ownerId, user) {
  const id = String(ownerId)
  if (id !== String(user.id) && !user.admin) return false
  return beacons.delete(id)
}

/** Every beacon that is up: [{ id (its owner), age and left (seconds), ...beacon }], oldest first. */
export function listBeacons(now = Date.now()) {
  sweep(now)
  return [...beacons].map(([id, { at, ...b }]) => ({
    id, age: Math.max(0, Math.round((now - at) / 1000)), left: Math.max(0, Math.round((at + BEACON_TTL_MS - now) / 1000)), ...b,
  }))
}
