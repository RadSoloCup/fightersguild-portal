// The guild star map: where members who chose to share their location are in Star Citizen.
//
// The launcher of a member who switched location sharing on reports where they are (the
// place names the game itself gives, nothing finer), the ship they sit in, and, when they
// switched that on as well, the contract they track. Positions are held in memory only:
// never written to the database, gone when the member stops sharing, leaves the game or
// goes quiet for a few minutes, and gone when the portal restarts.
//
// Rally points (a place a member marks for the guild to gather at) are kept the same way,
// for a few hours.

export const TTL_MS = 3 * 60_000
const MIN_GAP_MS = 1000
const MAX_PILOTS = 500

const pilots = new Map() // user id -> { handle, path, ids, state, to, from, fromIds, progress, at }

const text = (value, max) => (typeof value === 'string'
  ? [...value].filter(ch => ch >= ' ' && ch !== '\u007f').join('').trim().slice(0, max)
  : '')

const list = value => (Array.isArray(value) ? value.slice(0, 8).map(v => text(v, 80)).filter(Boolean) : [])

// Check a report from a launcher and cut it to size. Null when it says nothing usable.
export function cleanPosition(body) {
  if (!body || typeof body !== 'object') return null
  const path = list(body.path)
  if (!path.length) return null
  const state = ['jump', 'near'].includes(body.state) ? body.state : ''
  const progress = Number(body.progress)
  const ship = text(body.ship, 60)
  return {
    ship,
    role: ship && ['pilot', 'gunner', 'crew'].includes(body.role) ? body.role : '',
    contract: cleanContract(body.contract),
    handle: text(body.handle, 60),
    path,
    ids: list(body.ids),
    state,
    to: state ? text(body.to, 80) : '',
    from: state === 'jump' ? list(body.from) : [],
    fromIds: state === 'jump' ? list(body.fromIds) : [],
    progress: state === 'jump' && Number.isFinite(progress) ? Math.min(1, Math.max(0, Math.round(progress * 100) / 100)) : null,
  }
}

// The contract a member tracks, as their launcher reports it. Null when there is none.
function cleanContract(c) {
  if (!c || typeof c !== 'object') return null
  const count = n => (Number.isInteger(n) && n >= 0 ? Math.min(n, 999) : 0)
  const contract = {
    title: text(c.title, 120),
    giver: text(c.giver, 80),
    objective: text(c.objective, 200),
    done: count(c.done),
    total: count(c.total),
    endsAt: Number.isSafeInteger(c.endsAt) && c.endsAt > 0 ? c.endsAt : null,
  }
  return contract.title || contract.objective ? contract : null
}

function sweep(now) {
  for (const [id, p] of pilots) if (now - p.at > TTL_MS) pilots.delete(id)
}

// 'ok', or why not: 'bad' (nothing usable), 'fast' (too soon after the last one), 'full'.
export function setPosition(userId, body, now = Date.now()) {
  const clean = cleanPosition(body)
  if (!clean) return 'bad'
  const id = String(userId)
  const before = pilots.get(id)
  if (before && now - before.at < MIN_GAP_MS) return 'fast'
  sweep(now)
  if (!before && pilots.size >= MAX_PILOTS) return 'full'
  pilots.set(id, { ...clean, at: now })
  return 'ok'
}

export function clearPosition(userId) {
  pilots.delete(String(userId))
}

// Everyone on the map right now: [{ id, age (seconds), ...position }].
export function listPositions(now = Date.now()) {
  sweep(now)
  return [...pilots].map(([id, { at, ...p }]) => ({ id, age: Math.max(0, Math.round((now - at) / 1000)), ...p }))
}

// ── rally points ────────────────────────────────────────────────────────────

export const RALLY_TTL_MS = 6 * 3_600_000
const MAX_RALLIES = 200
const rallies = new Map() // user id -> { sys, body, place, note, at }

const key = value => (typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) : '')

// The place is named by the launcher's own keys for the system and the body, plus the name
// of a place on the body's surface. The portal does not know the map: it keeps them as text.
export function cleanRally(body) {
  if (!body || typeof body !== 'object') return null
  const rally = { sys: key(body.sys), body: key(body.body), place: text(body.place, 80), note: text(body.note, 80) }
  return rally.sys && rally.body ? rally : null
}

function sweepRallies(now) {
  for (const [id, r] of rallies) if (now - r.at > RALLY_TTL_MS) rallies.delete(id)
}

// One rally point a member: a new one replaces the old. 'ok', 'bad' or 'full'.
export function setRally(userId, body, now = Date.now()) {
  const clean = cleanRally(body)
  if (!clean) return 'bad'
  const id = String(userId)
  sweepRallies(now)
  if (!rallies.has(id) && rallies.size >= MAX_RALLIES) return 'full'
  rallies.set(id, { ...clean, at: now })
  return 'ok'
}

export function clearRally(userId) {
  rallies.delete(String(userId))
}

export function listRallies(now = Date.now()) {
  sweepRallies(now)
  return [...rallies].map(([id, { at, ...r }]) => ({ id, age: Math.max(0, Math.round((now - at) / 1000)), ...r }))
}
