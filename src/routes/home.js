import { Hono } from 'hono'
import { config } from '../config.js'
import { many } from '../db.js'
import { layout, html, member, timeAgo, fmtDate, fmtDay } from '../lib/html.js'

export const homeRoutes = new Hono()
const B = config.basePath

homeRoutes.get('/', async c => {
  const user = c.get('user')

  const events = await many(`
    SELECT e.id, e.title, e.starts_at, e.location,
      (SELECT count(*) FROM event_rsvps r WHERE r.event_id = e.id AND r.status = 'going') AS going
    FROM events e
    WHERE e.cancelled = FALSE AND e.starts_at > now() - interval '2 hours'
    ORDER BY e.starts_at LIMIT 5`)

  const threads = await many(`
    SELECT t.id, t.title, t.slug, t.last_post_at, t.post_count, t.author_id,
      c.name AS cat_name, c.slug AS cat_slug,
      u.username, u.global_name
    FROM forum_threads t
    JOIN forum_categories c ON c.id = t.category_id
    JOIN users u ON u.id = t.author_id
    WHERE t.deleted_at IS NULL AND c.slug <> ALL($1)
    ORDER BY t.last_post_at DESC LIMIT 8`, [config.hiddenCategories])

  return c.html(layout({
    title: '', user, active: '',
    body: html`
      <div class="stack">
        <div class="card spread home-top">
          <div>
            <h1 style="margin-bottom:.2em">Fighters Guild</h1>
            <p class="muted" style="margin:0">
              ${user ? html`Signed in as <strong>${user.name}</strong>.`
                     : html`<a href="${B}/auth/login">Sign in</a> to post.`}
            </p>
          </div>
          <a class="btn ghost get-launcher" href="${config.launcherUrl}"
            title="Installs the guild's Minecraft modpack and keeps it up to date. For Windows">Download the launcher</a>
        </div>

        <div class="spread" style="margin-top:10px"><h2>Next up</h2><a class="dim" href="${B}/events">All events →</a></div>
        ${events.length === 0
          ? html`<div class="empty">No upcoming events.</div>`
          : html`<div class="stack">${events.map(e => {
              const d = fmtDay(e.starts_at)
              return html`<a class="card row" style="text-decoration:none" href="${B}/events/${e.id}">
                <div class="event-date"><div class="d">${d.d}</div><div class="m">${d.m}</div></div>
                <div style="flex:1"><div class="title" style="color:var(--text-0);font-weight:650">${e.title}</div>
                  <div class="meta">${fmtDate(e.starts_at)}${e.location ? ` · ${e.location}` : ''} · ${e.going} going</div></div>
              </a>`
            })}</div>`}

        <div class="spread" style="margin-top:10px"><h2>Latest in the forum</h2><a class="dim" href="${B}/forum">All →</a></div>
        ${threads.length === 0
          ? html`<div class="empty">No threads yet.</div>`
          : html`<div class="list">${threads.map(t => html`
              <a class="list-item" href="${B}/forum/t/${t.id}/${t.slug}">
                <div class="spread">
                  <div><div class="title">${t.title}</div>
                    <div class="meta">${t.cat_name} · by ${member(t.author_id, t.global_name || t.username)}</div></div>
                  <div class="meta" style="text-align:right">${t.post_count} repl${Number(t.post_count) === 1 ? 'y' : 'ies'}<br>
                    <span class="dim">${timeAgo(t.last_post_at)}</span></div>
                </div></a>`)}</div>`}
      </div>`,
  }))
})
