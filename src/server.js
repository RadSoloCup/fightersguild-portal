import { startLeaderboard } from './lib/leaderboard.js'
const getLeaderboard = startLeaderboard(config, msg => console.log(msg))
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { cors } from 'hono/cors'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import http from 'node:http'
import { config, assertConfig } from './config.js'
import { pool, one } from './db.js'
import { migrate } from './migrate.js'
import { loadUser } from './auth/session.js'
import { layout, html, gatePage } from './lib/html.js'
import { renderMarkdown } from './lib/markdown.js'
import { sweepMembership, sweepWithoutToken } from './lib/membership.js'
import { pollGameServers } from './lib/gameservers.js'
import { startMissionBot } from './bot/missionbot.js'
import { pollStatus, getStatus } from './lib/status.js'
import { setCrosstalkStatus } from './lib/crosstalkStatus.js'
import { announceEvent } from './bot/announce.js'
import { homeRoutes } from './routes/home.js'
import { authRoutes, passedCheck } from './routes/auth.js'
import { registrationMode } from './lib/registration.js'
import { forumRoutes } from './routes/forum.js'
import { eventRoutes } from './routes/events.js'
import { serverRoutes } from './routes/servers.js'
import { missionRoutes } from './routes/missions.js'
import { adminRoutes } from './routes/admin.js'
import { starmapRoutes } from './routes/starmap.js'
import { telemetryRoutes } from './routes/telemetry.js'
import { loadColors, freshColors } from './lib/membercolor.js'

const B = config.basePath

const app = new Hono()

// Collapse trailing slashes with a scheme-relative redirect (behind a TLS proxy
// an absolute redirect would downgrade to http).
app.use('*', async (c, next) => {
  const { pathname, search } = new URL(c.req.url)
  if (pathname.length > 1 && pathname.endsWith('/') && c.req.method === 'GET') {
    return c.redirect(pathname.replace(/\/+$/, '') + search, 301)
  }
  await next()
})

// Static assets: <base>/static/* -> public/
app.use(`${B}/static/*`, serveStatic({
  root: './public',
  rewriteRequestPath: p => p.replace(`${B}/static`, ''),
}))

// Uploaded forum/mission images.
app.get(`${B}/uploads/:name`, async c => {
  const name = c.req.param('name')
  if (!/^[\w.-]+\.(png|jpe?g|gif|webp)$/i.test(name)) return c.notFound()
  try {
    const buf = await readFile(join(config.uploadDir, name))
    const ext = name.split('.').pop().toLowerCase()
    const type = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif'
      : ext === 'webp' ? 'image/webp' : 'image/jpeg'
    return c.body(buf, 200, { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' })
  } catch { return c.notFound() }
})

// Launcher distribution: distribution.json + the packaged mod/config files it
// references (built by Nebula). No portal session required — the desktop
// launcher has no browser session to gate on, so this is public, same as any
// other unlisted download link. Uses serveStatic (not readFile) since these
// files can be GB-scale; serveStatic streams and supports range requests,
// which readFile-into-memory (as used for small forum image uploads below)
// would not handle well.
app.use('/downloads/*', serveStatic({
  root: config.downloadsDir,
  rewriteRequestPath: p => p.replace('/downloads', ''),
}))

// The theater: a fixed, narrow set of movie files (not the whole Jellyfin
// library) driven by a CC:Tweaked script on the in-world Waterframes
// projector. serveStatic (not readFile) for the same reason as /downloads —
// these are GB-scale and need range-request support for video seeking.
app.use('/theater/*', cors())
app.use('/theater/*', serveStatic({
  root: config.theaterDir,
  rewriteRequestPath: p => p.replace('/theater', ''),
}))

// Standalone downloadable extras (e.g. the Linux/Mac modpack export) linked
// from the Minecraft page, kept separate from downloadsDir so a manifest
// rebuild never wipes them.
app.use('/extras/*', cors())
app.use('/extras/*', serveStatic({
  root: config.extrasDir,
  rewriteRequestPath: p => p.replace('/extras', ''),
}))

// These are fully public, no-auth data (the mod list, keybinds, recipe
// index, update posts). CORS is needed here because the desktop launcher's
// webview fetches these URLs directly from a different origin (tauri://) —
// browsers block reading the response body cross-origin without this,
// even for a plain public GET.
app.use('/minecraft/*', cors())
app.use('/updates/*', cors())

// Modpack update pages: public changelog/announcement pages, styled as
// standalone one-off HTML (not the portal's Hono layout). No sign-in
// required — these are meant to be shareable with anyone, guild member
// or not.
app.get('/updates', c => c.redirect('/updates/modpack-1-3'))
app.get('/updates/modpack-1-3', async c => {
  const html = await readFile('./public/updates/modpack-1-3.html', 'utf8')
  return c.html(html)
})
app.get('/updates/modpack-1-4', async c => {
  const html = await readFile('./public/updates/modpack-1-4.html', 'utf8')
  return c.html(html)
})
app.get('/updates/modpack-1-5', async c => {
  const html = await readFile('./public/updates/modpack-1-5.html', 'utf8')
  return c.html(html)
})
// Not a real update, not in updates-index.json, not linked from the tabbar
// or minecraft hub anywhere. Standalone ARG page, content changes in place
// over time at this same URL.
app.get('/updates/leak', async c => {
  const html = await readFile('./public/updates/leak.html', 'utf8')
  return c.html(html)
})
app.use('/updates/assets/*', serveStatic({
  root: './public/updates/assets',
  rewriteRequestPath: p => p.replace('/updates/assets', ''),
}))

// The Minecraft hub: download, updates (blog style, each post keeps its own
// page under /updates/*), full mod list, and keybinds — all in one public
// page with client-side tabs. Linked from the portal's nav (see
// lib/html.js), but reachable and fully functional without signing in,
// same as the update pages above. The mod list and keybind data here are
// generated from the actual installed mods (mods.toml metadata + options.txt)
// rather than hand-maintained, so they won't drift as mods change.
app.get('/minecraft', async c => {
  const html = await readFile('./public/minecraft/index.html', 'utf8')
  return c.html(html)
})
app.get('/updates/mods', c => c.redirect('/minecraft#mods'))
// The BlueMap render, copied in from the server. Served before the static Minecraft page.
app.use('/minecraft/map/*', cors())
// Live player positions. The web app polls maps/<id>/live/players.json (and markers.json) about once a second, but
// the published map is a static copy, so pass those through to BlueMap's own web server on the MC container. One
// upstream request per second however many people watch. Player heads too, since anyone who joined after the last
// publish has no head in the copy. If the server is unreachable the map still works, just without players.
// node:http rather than fetch: a container name like "FTB-Direwolf20-1.20" ends in a number, which the URL
// parser behind fetch rejects as a malformed IPv4 address, though DNS resolves it fine.
const liveCache = new Map()
const liveTarget = config.mapLiveUrl.match(/^http:\/\/([^/:]+)(?::(\d+))?$/)
function fetchLive(path, ttl) {
  const hit = liveCache.get(path)
  if (hit && Date.now() - hit.at < ttl) return hit.res
  const res = new Promise(done => {
    const req = http.get({ host: liveTarget[1], port: liveTarget[2] || 80, path, timeout: 2000 }, r => {
      const chunks = []
      r.on('data', d => chunks.push(d))
      r.on('end', () => done(r.statusCode === 200 ? { type: r.headers['content-type'] || 'application/octet-stream', body: Buffer.concat(chunks) } : null))
      r.on('error', () => done(null))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => done(null))
  })
  liveCache.set(path, { at: Date.now(), res })
  return res
}
app.get('/minecraft/map/*', async (c, next) => {
  const m = c.req.path.match(/^\/minecraft\/map(\/maps\/[a-z0-9_]+\/(live\/(players|markers)\.json|assets\/playerheads\/[0-9a-f-]+\.png))$/)
  if (!m || !liveTarget) return next()
  const isHead = m[2].startsWith('assets/')
  const live = await fetchLive(m[1], isHead ? 600_000 : 1000)
  if (live) return c.body(live.body, 200, { 'Content-Type': live.type, 'Cache-Control': isHead ? 'public, max-age=600' : 'no-store' })
  if (m[3] === 'players') return c.json({ players: [] }, 200, { 'Cache-Control': 'no-store' })
  return next()
})
// The web app asks for hires tiles as .prbm, but BlueMap stores them gzipped as .prbm.gz (its own web server
// and nginx's gzip_static map one to the other). Serve the .gz with Content-Encoding so the browser inflates
// it; a missing tile is a 204, which the web app draws as empty. Without this, zooming in shows a black square.
app.get('/minecraft/map/*', async (c, next) => {
  if (!c.req.path.endsWith('.prbm')) return next()
  const root = resolve(config.mapDir)
  const file = resolve(root, decodeURIComponent(c.req.path.slice('/minecraft/map/'.length)) + '.gz')
  if (!file.startsWith(root + sep)) return c.text('Not found', 404)
  try {
    return c.body(await readFile(file), 200, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=300' })
  } catch {
    return c.body(null, 204)
  }
})
app.use('/minecraft/map/*', serveStatic({
  root: config.mapDir,
  rewriteRequestPath: p => p.replace('/minecraft/map', ''),
}))
app.all('/minecraft/map/*', c => c.text('Not found', 404))

app.get('/minecraft/leaderboard.json', c => c.json(getLeaderboard()))

// Minecraft server status for the launcher, from the background poller. Status and player counts only:
// no host, port or join details.
app.get('/minecraft/status.json', async c => {
  const s = await one(
    `SELECT status, players_online, players_max, checked_at FROM game_servers
      WHERE game ILIKE 'minecraft' AND check_type <> 'none' ORDER BY position, id LIMIT 1`,
  ).catch(() => null)
  c.header('Cache-Control', 'no-store')
  return c.json(s
    ? { status: s.status, playersOnline: s.players_online, playersMax: s.players_max, checkedAt: s.checked_at }
    : { status: 'unknown' })
})

app.use('/minecraft/*', serveStatic({
  root: './public/minecraft',
  rewriteRequestPath: p => p.replace('/minecraft', ''),
}))

// Machine-to-machine: the Crosstalk bridge POSTs its health snapshot here.
// Bearer-authenticated, outside the sign-in gate.
app.post(`${B}/api/status/crosstalk`, async c => {
  if (!config.status.ingestToken) return c.text('not configured', 404)
  if (c.req.header('authorization') !== `Bearer ${config.status.ingestToken}`) return c.text('unauthorized', 401)
  let body
  try { body = await c.req.json() } catch { return c.text('bad json', 400) }
  setCrosstalkStatus(body)
  return c.body(null, 204)
})

// Machine-to-machine: the cached status board (services + bots), for the
// Crosstalk bridge's down / back-up alerts. Same bearer token as above.
app.get(`${B}/api/status`, c => {
  if (!config.status.ingestToken) return c.text('not configured', 404)
  if (c.req.header('authorization') !== `Bearer ${config.status.ingestToken}`) return c.text('unauthorized', 401)
  return c.json(getStatus())
})

// Machine-to-machine: other services (e.g. fightersguild-mc-events, for a
// seasonal battlepass launch) POST here to create an Events-page entry —
// same shape as the human "new event" form, minus the browser session.
// Reuses the normal insert path, so it also cross-posts to Fluxer via
// announceEvent() exactly like a human-created event does.
app.post(`${B}/api/events/ingest`, async c => {
  if (!config.events.ingestToken) return c.text('not configured', 404)
  if (c.req.header('authorization') !== `Bearer ${config.events.ingestToken}`) return c.text('unauthorized', 401)

  let body
  try { body = await c.req.json() } catch { return c.text('bad json', 400) }
  const title = String(body.title || '').trim().slice(0, 140)
  const startsAt = body.startsAt ? new Date(body.startsAt) : null
  const endsAt = body.endsAt ? new Date(body.endsAt) : null
  const location = String(body.location || '').trim().slice(0, 200)
  const bodyMd = String(body.body || '').trim().slice(0, 8000)
  if (!title || !startsAt || isNaN(startsAt.getTime())) return c.text('title and a valid startsAt are required', 400)

  const creatorId = body.creatorId || config.events.defaultCreatorId
  const creator = creatorId ? await one('SELECT * FROM users WHERE id = $1', [creatorId]) : null
  if (!creator) {
    return c.text('no creator user found — set EVENTS_INGEST_DEFAULT_CREATOR_ID to a user id that has signed into the Portal at least once, or pass creatorId', 400)
  }

  const e = await one(`
    INSERT INTO events (creator_id, title, body_md, body_html, location, starts_at, ends_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [creator.id, title, bodyMd, bodyMd ? renderMarkdown(bodyMd) : '', location, startsAt, endsAt])

  announceEvent({ event: e, creator }).catch(() => {})
  return c.json({ id: e.id, url: `${config.baseUrl}/events/${e.id}` })
})

// Everything below the base path.
const portal = new Hono()
portal.use('*', loadUser)
// Members' colours, for every page a member sees (lib/membercolor.js).
portal.use('*', async (c, next) => {
  const user = c.get('user')
  if (user) await freshColors(user.id)
  await next()
})

// The launcher's star map and telemetry talk JSON: their routes answer for themselves (401
// when not signed in), ahead of the sign-in page below.
portal.route('/api/starmap', starmapRoutes)
portal.route('/api/telemetry', telemetryRoutes)

// Auth gate: nothing under /portal is visible without a signed-in guild member.
// Only the /auth/* flow is open.
portal.use('*', async (c, next) => {
  if (c.get('user')) return next()
  if (c.req.path.startsWith(`${B}/auth`)) return next()
  if (c.req.method === 'GET') {
    // Where they were headed, so signing in lands them there and not on the home page.
    const asked = c.req.query('next')
    const here = c.req.path === B ? (typeof asked === 'string' ? asked : '') : c.req.path
    const next = here.startsWith(`${B}/`) && !here.startsWith(`${B}/auth`) ? here : ''
    return c.html(gatePage({ verified: passedCheck(c), next, registration: await registrationMode() }))
  }
  return c.text('Sign in required', 401)
})

portal.route('/auth', authRoutes)
portal.route('/servers', serverRoutes)
portal.route('/forum', forumRoutes)
portal.route('/missions', missionRoutes)
portal.route('/events', eventRoutes)
portal.route('/admin', adminRoutes)
portal.route('/', homeRoutes)

app.route(B, portal)

// Bare "/" -> the portal home (handy when hit directly).
app.get('/', c => c.redirect(B))
app.get('/healthz', c => c.text('ok'))

app.notFound(c => {
  if (!c.get('user')) return c.redirect(B)
  return c.html(layout({
    title: 'Not found', user: c.get('user'),
    body: html`<div class="empty"><h1>404</h1><p>Nothing here.</p><p><a href="${B}">Portal home</a></p></div>`,
  }), 404)
})

app.onError((err, c) => {
  console.error(new Date().toISOString(), 'unhandled:', err.stack || err)
  return c.html(layout({
    title: 'Error', user: c.get('user'),
    body: html`<div class="empty"><h1>Something broke</h1><p class="muted">The error's been logged.</p>
      <p><a href="${B}">Portal home</a></p></div>`,
  }), 500)
})

async function main() {
  assertConfig()
  await migrate()
  await loadColors().catch(e => console.error('member colors:', e.message))

  serve({ fetch: app.fetch, port: config.port }, info => {
    console.log(new Date().toISOString(), `portal listening on :${info.port}  base=${B}  origin=${config.publicOrigin}`)
  })

  // Membership + profile re-sync loop.
  const tick = () => sweepMembership().then(sweepWithoutToken).catch(e => console.error('sweep:', e.message))
  setTimeout(tick, 20_000)
  setInterval(tick, 5 * 60_000)

  // Game-server status poll.
  const pollServers = () => pollGameServers().catch(e => console.error('server poll:', e.message))
  setTimeout(pollServers, 8_000)
  setInterval(pollServers, 2 * 60_000)

  // Mission board: listen for `!mission` in the Fluxer channel.
  startMissionBot()

  // Service + bot status board (Servers page).
  const pollSvc = () => pollStatus().catch(e => console.error('status poll:', e.message))
  setTimeout(pollSvc, 12_000)
  setInterval(pollSvc, 60_000)

  const shutdown = async () => {
    console.log('shutting down')
    try { await pool.end() } catch {}
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('unhandledRejection', e => console.error('unhandledRejection', e?.stack || e))
}

main().catch(err => { console.error('fatal:', err.stack || err); process.exit(1) })
