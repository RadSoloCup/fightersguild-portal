import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { config } from '../config.js'
import { layout, html } from '../lib/html.js'
import { upsertUser, removeUserAccess } from '../lib/users.js'
import { syncChatAdmin } from '../lib/membership.js'
import { decryptToken } from '../lib/crypto.js'
import { one } from '../db.js'
import {
  authorizeUrl, pkcePair, randomState,
  exchangeCode, userinfo, isGuildMember, revoke,
} from '../auth/oauth.js'
import { issueSession, clearSession, setFlow, takeFlow } from '../auth/session.js'
import { issueChallenge, checkAnswer, issuePass, validPass, PASS_COOKIE, PASS_TTL_SECONDS } from '../lib/captcha.js'
import { registrationMode } from '../lib/registration.js'

export const authRoutes = new Hono()
const B = config.basePath

function safeNext(n) {
  if (typeof n !== 'string' || !n.startsWith(B) || n.startsWith(`${B}/auth`)) return B
  return n
}

// Has this browser done the front-page check? (See lib/captcha.js.)
export const passedCheck = c => validPass(getCookie(c, PASS_COOKIE))

// Sign-in and sign-up only start from the front page, after the check there.
function backToFrontPage(c) {
  const next = safeNext(c.req.query('next'))
  return c.redirect(next === B ? B : `${B}?next=${encodeURIComponent(next)}`)
}

async function startFlow(c) {
  const next = safeNext(c.req.query('next'))
  const state = randomState()
  const { verifier, challenge } = pkcePair()
  await setFlow(c, { state, verifier, next })
  return authorizeUrl({ state, challenge })
}

authRoutes.get('/login', async c => {
  if (!c.get('user') && !passedCheck(c)) return backToFrontPage(c)
  return c.redirect(await startFlow(c))
})

// New here: make an account on the chat server first, then carry on into the same
// sign-in. The chat server's own sign-up page does the work; it is told where to send
// the person afterwards (its web app's authorize page, same site, as a path).
authRoutes.get('/register', async c => {
  if (c.get('user')) return c.redirect(B)
  if (!passedCheck(c)) return backToFrontPage(c)
  if ((await registrationMode()) === 'closed') return c.redirect(B)
  const authorize = new URL(await startFlow(c))
  const after = authorize.pathname.replace(/^\/api\/v\d+/, '') + authorize.search
  return c.redirect(`${config.fluxerPublic}/register?redirect_to=${encodeURIComponent(after)}`)
})

// The front-page check: hand out a challenge, take the answer.
authRoutes.get('/captcha', c => {
  c.header('cache-control', 'no-store')
  return c.json(issueChallenge())
})

authRoutes.post('/captcha', async c => {
  let answer
  try { answer = await c.req.json() } catch { return c.json({ ok: false, reason: 'bad' }, 400) }
  const result = checkAnswer(answer ?? {})
  c.header('cache-control', 'no-store')
  if (!result.ok) return c.json(result, 400)
  setCookie(c, PASS_COOKIE, issuePass(), {
    path: B || '/',
    httpOnly: true,
    secure: config.publicOrigin.startsWith('https'),
    sameSite: 'Lax',
    maxAge: PASS_TTL_SECONDS,
  })
  return c.json({ ok: true })
})

authRoutes.get('/callback', async c => {
  const err = c.req.query('error')
  const code = c.req.query('code')
  const state = c.req.query('state')
  const flow = await takeFlow(c)

  if (err) return c.html(errorPage(c, `The chat server returned "${err}". Try signing in again.`), 400)
  if (!flow || !code || !state || state !== flow.state) {
    return c.html(errorPage(c, 'That sign-in link expired or was tampered with. Start again.'), 400)
  }

  let tokenSet, info
  try {
    tokenSet = await exchangeCode({ code, verifier: flow.verifier })
    info = await userinfo(tokenSet.access_token)
  } catch (e) {
    console.error('oauth callback:', e.message)
    return c.html(errorPage(c, 'Could not complete sign-in with the Fighters Guild chat server.'), 502)
  }

  let member = false
  try { member = await isGuildMember(tokenSet.access_token) } catch (e) { console.error('guild check:', e.message) }
  if (!member) {
    try { await revoke(tokenSet.refresh_token) } catch {}
    return c.html(notMemberPage(c), 403)
  }

  const user = await upsertUser(info, tokenSet)
  // Admin by way of the chat server (owner, Staff badge, an Administrator role): known at once.
  try { await syncChatAdmin(user.id) } catch (e) { console.error('chat admin:', e.message) }
  await issueSession(c, user)
  return c.redirect(safeNext(flow.next))
})

authRoutes.get('/logout', async c => {
  const u = c.get('user')
  if (u) {
    const row = await one('SELECT refresh_token FROM oauth_tokens WHERE user_id = $1', [u.id])
    if (row) { await revoke(decryptToken(row.refresh_token)); await removeUserAccess(u.id) }
  }
  clearSession(c)
  return c.redirect(B)
})

function errorPage(c, msg) {
  return layout({
    title: 'Sign-in problem', user: c.get('user'),
    body: html`<div class="stack"><h1>Sign-in problem</h1>
      <div class="notice error">${msg}</div>
      <p><a class="btn" href="${B}/auth/login">Try again</a></p></div>`,
  })
}

function notMemberPage(c) {
  return layout({
    title: 'Members only', user: null,
    body: html`<div class="stack"><h1>Members only</h1>
      <p class="muted">The Operations Center is for members of the <strong>Fighters Guild</strong> chat server.
      Your account isn't in that server yet.</p>
      <p><a class="btn ghost" href="${config.fluxerPublic}">Open the chat server</a></p></div>`,
  })
}
