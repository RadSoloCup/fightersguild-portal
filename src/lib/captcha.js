// The check on the front page ("Quantum drive calibration"): a small, self-contained
// captcha in the guild's own style. Nothing is loaded from, or sent to, anyone else.
//
// Two parts, both needed:
//   1. A gesture: line the marker up with a ring whose position the server picked.
//   2. A proof of work: find the number n (0..MAX_NUMBER) with sha256(salt + n) = hash.
//      A browser needs around a second for it; a script hammering the sign-in has to
//      pay that for every attempt.
//
// A challenge is not stored anywhere: everything the server needs to check an answer is
// in the token, signed with a key only the server has. A used token is remembered until
// it would have expired anyway, so an answer cannot be sent twice.
//
// Passing sets a signed cookie, and /auth/login and /auth/register refuse to start
// without it. That cookie only says "a person did the check here"; it grants nothing
// else. The chat server keeps its own protection for sign-ups on top of this.

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'

export const PASS_COOKIE = 'fgp_human'
export const PASS_TTL_SECONDS = 30 * 24 * 3600

const MAX_NUMBER = 400_000 // search space: about 200,000 hashes on average (half a second on a desktop, a few on a phone)
const CHALLENGE_TTL_MS = 3 * 60_000
const MIN_SOLVE_MS = 600 // faster than a person can read the panel and move the marker
const TOLERANCE = 3 // on the 0..100 track
const TARGET_MIN = 20 // the marker starts at 0, so the ring is never right next to it
const TARGET_MAX = 88

// A key of its own, derived from the session secret, so a captcha token can never pass
// for a session token or the other way round.
const key = createHmac('sha256', config.session.secret).update('fgp-captcha-v1').digest()
const mac = text => createHmac('sha256', key).update(text).digest('base64url')
const sha256hex = text => createHash('sha256').update(text).digest('hex')

function sameMac(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

// token signature -> when it expires. Small: entries live three minutes.
const used = new Map()
function prune(now) {
  if (used.size < 500) return
  for (const [sig, exp] of used) if (exp <= now) used.delete(sig)
}

export function issueChallenge(now = Date.now()) {
  const salt = randomBytes(12).toString('base64url')
  const number = randomInt(0, MAX_NUMBER + 1)
  const hash = sha256hex(salt + number)
  const target = randomInt(TARGET_MIN, TARGET_MAX + 1)
  const payload = `${salt}.${hash}.${target}.${now}`
  return { salt, hash, max: MAX_NUMBER, target, token: `${payload}.${mac(payload)}` }
}

// -> { ok: true } or { ok: false, reason } where reason is one of:
// 'bad' (malformed or forged), 'expired', 'fast', 'aim', 'work', 'used'.
export function checkAnswer({ token, number, position }, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 400) return { ok: false, reason: 'bad' }
  const parts = token.split('.')
  if (parts.length !== 5) return { ok: false, reason: 'bad' }
  const [salt, hash, targetText, issuedText, sig] = parts
  if (!sameMac(sig, mac(`${salt}.${hash}.${targetText}.${issuedText}`))) return { ok: false, reason: 'bad' }

  const issued = Number(issuedText)
  const target = Number(targetText)
  if (now - issued > CHALLENGE_TTL_MS) return { ok: false, reason: 'expired' }
  if (now - issued < MIN_SOLVE_MS) return { ok: false, reason: 'fast' }

  const pos = Number(position)
  if (!Number.isFinite(pos) || Math.abs(pos - target) > TOLERANCE) return { ok: false, reason: 'aim' }

  const n = Number(number)
  if (!Number.isInteger(n) || n < 0 || n > MAX_NUMBER || sha256hex(salt + n) !== hash) return { ok: false, reason: 'work' }

  if (used.has(sig)) return { ok: false, reason: 'used' }
  prune(now)
  used.set(sig, issued + CHALLENGE_TTL_MS)
  return { ok: true }
}

// The "a person did the check" cookie: "<expiry in seconds>.<signature>".
export function issuePass(now = Date.now()) {
  const exp = Math.floor(now / 1000) + PASS_TTL_SECONDS
  return `${exp}.${mac(`pass.${exp}`)}`
}

export function validPass(value, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 200) return false
  const dot = value.indexOf('.')
  if (dot < 1) return false
  const exp = Number(value.slice(0, dot))
  if (!Number.isInteger(exp) || exp * 1000 <= now) return false
  return sameMac(value.slice(dot + 1), mac(`pass.${exp}`))
}
