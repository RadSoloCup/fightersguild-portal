# Fighters Guild Portal

The members' site of the Fighters Guild: a web app that runs next to the guild's
[Fluxer](https://github.com/fluxerapp/fluxer) chat server and handles everything
around the chat. It is served under `https://chat.example.com/portal` and is also a
tab in the [desktop client](https://github.com/RadSoloCup/fightersguild-app).

It hosts the guild's Minecraft pages, a forum and an events calendar, and watches the
guild's game servers and services.

---

## What it does

### Minecraft pages

Public, no sign in needed, under `/minecraft`: the modpack download, the update posts
(each with a page of its own under `/updates`), the full mod list, the keybinds, a
player leaderboard, and a live 3D map of the server
([BlueMap](https://bluemap.bluecolored.de)) with the players on it. The
[launcher](https://github.com/RadSoloCup/fightersguild-launcher) reads its news, the
changelog and the server's status from the same place, and the modpack's files from
`/downloads`.

### Forum

Markdown threads with categories, per user read tracking, and image uploads
(paste, drop, or pick a file). Admins can pin, lock, move between categories, and
delete threads, and every moderation action is logged. Seeded categories:
Announcements (admin post only), Recruitment, Guides, Off topic. A category can be
put away without deleting anything: name its slug in `HIDDEN_FORUM_CATEGORIES`.

### Events calendar

Anyone signed in can schedule an event with a time and location. RSVP is going,
interested, or can't.

### Game server list

The guild's game servers (Minecraft, Hytale, and so on) with a background up or
down check every couple of minutes. For Minecraft style servers it does a real
server list ping and shows player count, version, and MOTD; for other games it
falls back to a TCP reachability check. Each server card has a copy address
button and an optional one click join link. Admins manage the list, including an
optional faded box art background per game.

### Service status board

On the Servers page, a live status panel for the whole stack: the chat service,
the API, the realtime gateway, the voice server, and each guild bot (up or
down, read from the gateway). The
[Crosstalk bridge](https://github.com/RadSoloCup/fightersguild-crosstalk) also
pushes its own health here (Fluxer link, Discord link, text bridge, voice
bridge) when `STATUS_INGEST_TOKEN` is set.

### Member colours

Every member has a colour of their own. It is handed out in joining order
(`users.color_index`, migration 010) and turned into a colour by
`src/lib/membercolor.js`, which steps round the colour wheel by the golden angle
so that members who joined one after another are far apart. The Portal shows a
member's name in that colour and rings their picture with it wherever they
appear.

### Admin

Who is an admin comes two ways, and either is enough. **From the chat server**:
its owner, anyone with the Staff badge, and anyone holding a server role with
the Administrator permission is an admin of the Portal for as long as that
lasts. The Portal's bot reads it at sign-in and at every membership check
(`users.chat_admin`), so it follows the chat server both ways. (The chat
server's own admin-panel rights are hidden from apps, so they cannot be used
for this.) **Granted in the Portal**: "Make admin" on the Members page, and
everyone in `PORTAL_ADMIN_IDS` at each sign-in (`users.is_admin`); that stays
until "Remove admin".

An admin area with a dashboard, forum category management, the game server list,
the moderation log, and a member list where admins can grant or revoke admin and
revoke or restore a member's Portal access.

---

## How sign in works

The Portal has no accounts of its own. It is an **OAuth2 client of the chat
server**, so signing in uses your existing Fighters Guild chat identity as the
gateway: one consent screen on the first visit, then it is silent. The Portal
reads your username and avatar from the chat server and keeps them in sync, and
it checks that you are still a member of the Fighters Guild server; if you leave,
Portal access is revoked within the hour.

Only members of the guild server can see anything. To everyone else the Portal is
a single sign in page that reveals nothing about the guild.

Scopes requested: `identify` and `guilds`. The refresh token the Portal stores to
re check membership is encrypted at rest.

### The front page

Before the sign in button works, the front page asks for a short check in the
guild's own style: slide a marker onto a ring while the browser does a small proof of work. It is self contained: nothing is loaded
from or sent to anyone else, no challenge is stored, and passing only sets a
cookie that says a person did the check here (`src/lib/captcha.js`).

When the chat server lets people register (its registration mode is open or
approval), the front page also has a "Create an account" button that sends the
visitor to the chat server's own sign up page. In approval mode the page says
that new accounts are checked by an officer first; the approving itself is done
in the chat server's admin panel, not here.

The front page and the home page link the newest installer of the
[launcher](https://github.com/RadSoloCup/fightersguild-launcher)
(`LAUNCHER_DOWNLOAD_URL` to point it somewhere else). The link is left out when
the page is shown inside the launcher.

---

## Running it

The Portal runs as a container on the Fluxer stack's Docker network, alongside
Postgres and the chat API. It runs its own database migrations on boot.

### 1. Database

In the Fluxer Postgres container:

```sql
CREATE ROLE portal LOGIN PASSWORD 'a-strong-password';
CREATE DATABASE portal OWNER portal;
```

### 2. OAuth2 application

In the chat server's settings, create an application named "Fighters Guild
Portal" and register the redirect URI
`https://chat.example.com/portal/auth/callback`. Note the client id and secret.

### 3. Portal bot

Create a bot account for the Portal and invite it to the guild with View
Channels, Send Messages, Embed Links and Read Message History. It posts new forum
threads and events in the chat, and its gateway connection is where the status board
reads which services and bots are up, so it must be a guild member, not just a webhook.

### 4. Config

Copy `.env.example` to `portal.env` and fill in `OAUTH_CLIENT_ID`,
`OAUTH_CLIENT_SECRET`, `SESSION_SECRET` (`openssl rand -hex 32`),
`TOKEN_ENC_KEY` (`openssl rand -hex 32`), the database password,
`FIGHTERS_GUILD_ID`, `PORTAL_ADMIN_IDS` (your chat user id) and `PORTAL_BOT_TOKEN`.

Note: the chat API rejects requests that do not arrive through the reverse proxy,
so `FLUXER_API_INTERNAL` must be the public URL
(`https://chat.example.com/api/v1`), not an internal container address. The
hairpin is cheap.

### 5. Compose and reverse proxy

Add the service from `compose.snippet.yml` to the Fluxer Compose project, add the
route from `Caddyfile.snippet` to the Fluxer Caddyfile, bring it up, and reload
the proxy.

### Local dev

```bash
npm install
DATABASE_URL=postgres://... OAUTH_CLIENT_ID=... OAUTH_CLIENT_SECRET=... \
SESSION_SECRET=$(openssl rand -hex 32) \
PORTAL_PUBLIC_ORIGIN=http://localhost:3000 PORTAL_BASE_PATH=/portal \
FLUXER_API_INTERNAL=https://chat.example.com/api/v1 \
FIGHTERS_GUILD_ID=... \
npm start
```

---

## Layout

```
src/
  server.js          Hono app, static, auth gate, membership sweep, pollers
  config.js  db.js  migrate.js
  auth/
    oauth.js         chat server OAuth2 client (PKCE, token, userinfo, guild check)
    session.js       signed cookie session, requireAuth / requireAdmin
  routes/
    home.js  auth.js  forum.js  events.js  servers.js  admin.js
  lib/
    html.js          layout and formatting (hono/html server rendering)
    markdown.js       markdown-it plus sanitize-html
    gameservers.js    TCP and Minecraft ping checks
    status.js         service and bot status board
    crypto.js         AES-256-GCM for stored refresh tokens
    users.js  slug.js  membership.js  forum.js  gameart.js  modlog.js
  bot/
    announce.js      cross posts to chat channels
    gateway.js       minimal chat gateway client (receive only)
    client.js        the bot's one live connection
migrations/*.sql
public/minecraft/    the public Minecraft pages
public/updates/      the update posts
public/portal.css    the blue theme
```

## Notes

- All state lives in Postgres. Back it up with `pg_dump portal`.
- A five minute sweep re checks each member's guild membership and refreshes
  their name and avatar.

## Credits

| | | License |
|---|---|---|
| [**Hono**](https://hono.dev) and [`@hono/node-server`](https://github.com/honojs/node-server) | web framework and server rendering (`hono/html`, `hono/jwt`) | MIT |
| [`pg`](https://node-postgres.com) | PostgreSQL client | MIT |
| [`markdown-it`](https://github.com/markdown-it/markdown-it) | forum and event markdown rendering | MIT |
| [`sanitize-html`](https://github.com/apostrophecms/sanitize-html) | scrubs rendered HTML | MIT |
| [**Fluxer**](https://github.com/fluxerapp/fluxer) | the chat platform. The Portal is an OAuth2 client of it and uses its accounts. | AGPL-3.0 |
| [PostgreSQL](https://www.postgresql.org) | the database, runs alongside the Fluxer stack | PostgreSQL License |

The blue theme (`public/portal.css`) is original work.

## License

Copyright &copy; 2026 Fighters Guild. Licensed under the
[GNU AGPL v3](https://www.gnu.org/licenses/agpl-3.0.html), see [`LICENSE`](LICENSE).

The Portal is a network service. Per AGPL section 13 it links its own source in
the page footer, and if you run a modified copy you must do the same for your
users.

---

Made in Canada 🇨🇦
