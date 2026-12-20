// Does the chat server take new accounts right now? Asked of the chat server itself
// (its public description at /.well-known/fluxer), so the front page only offers
// "Create an account" when that will actually work, and says so when new accounts
// wait for approval. The answer is kept for two minutes.

import { config } from '../config.js'

const KEEP_MS = 2 * 60_000
let cached = { mode: null, at: 0 }
let pending = null

async function ask() {
  const res = await fetch(`${config.fluxerPublic}/.well-known/fluxer`, {
    headers: { accept: 'application/json', 'user-agent': config.userAgent },
    signal: AbortSignal.timeout(5000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const mode = (await res.json())?.registration?.mode
  return ['open', 'approval', 'closed'].includes(mode) ? mode : null
}

// -> 'open' | 'approval' | 'closed' | null (could not find out)
export async function registrationMode(now = Date.now()) {
  if (now - cached.at < KEEP_MS) return cached.mode
  pending ??= ask()
    .then(mode => { cached = { mode, at: Date.now() } })
    .catch(e => {
      console.error('registration mode:', e.message)
      // Keep the last known answer; ask again in half a minute.
      cached = { mode: cached.mode, at: Date.now() - KEEP_MS + 30_000 }
    })
    .finally(() => { pending = null })
  await pending
  return cached.mode
}
