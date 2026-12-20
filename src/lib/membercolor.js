import { many } from '../db.js'

// Every member has a colour of their own. The portal shows it wherever it shows the member,
// and the launcher's star map uses the same one. users.color_index is handed out in joining
// order (migration 010); the colour is that many steps round the colour wheel by the golden
// angle, which keeps members who joined one after another far apart, however many there are.
const GOLDEN_ANGLE = 137.50776405

function hex(h, s, l) {
  s /= 100
  l /= 100
  const a = s * Math.min(l, 1 - l)
  const part = n => {
    const k = (n + h / 30) % 12
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(v * 255).toString(16).padStart(2, '0')
  }
  return `#${part(0)}${part(8)}${part(4)}`
}

/** The colour for a place in the joining order, as #rrggbb. Light enough for the dark pages. */
export function colorFor(index) {
  const n = Math.max(0, Math.trunc(Number(index)) || 0)
  return hex((200 + n * GOLDEN_ANGLE) % 360, 78, [66, 74, 60][n % 3])
}

let colors = new Map()
let loadedAt = 0
let loading = null

export async function loadColors() {
  const rows = await many('SELECT id, color_index FROM users')
  colors = new Map(rows.map(r => [String(r.id), colorFor(r.color_index)]))
  loadedAt = Date.now()
}

/** Keep the list fresh: one read a minute at most, and at once when `id` is not in it yet. */
export async function freshColors(id) {
  if (Date.now() - loadedAt < 60_000 && (!id || colors.has(String(id)))) return
  loading ??= loadColors().catch(e => console.error('member colors:', e.message)).finally(() => { loading = null })
  await loading
}

/** A member's colour, or '' for someone the list does not have yet. */
export const colorOf = id => colors.get(String(id)) ?? ''

/** For tests: put a list in place without a database. */
export function setColorsForTest(entries) {
  colors = new Map(entries)
  loadedAt = Date.now()
}
