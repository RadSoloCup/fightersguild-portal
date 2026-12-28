import { EventEmitter } from 'node:events'
import { config } from '../config.js'

// Minimal Fluxer gateway client: just enough to stay connected and read who is
// online, for the status board. Discord-wire-compatible opcodes. No voice, no presence.
const OP = {
  DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7,
  INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11,
  REQUEST_GUILD_MEMBERS: 8,
}

const log = (...a) => console.log(new Date().toISOString(), '[gateway]', ...a)

async function getGatewayUrl() {
  const res = await fetch(`${config.fluxerApiInternal}/gateway/bot`, {
    headers: {
      authorization: `Bot ${config.bot.token}`,
      'user-agent': config.userAgent,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`gateway/bot → ${res.status}`)
  return (await res.json()).url
}

export class GatewayClient extends EventEmitter {
  constructor() {
    super()
    this.ws = null
    this.seq = null
    this.sessionId = null
    this.resumeUrl = null
    this.heartbeatTimer = null
    this.awaitingAck = false
    this.reconnectDelay = 1000
    this.botUserId = null
    this.closed = false
    this.connected = false
    this.watchdog = null
    this.heartbeatStart = null
    // Sockets whose close has already been handled (by the close event or by
    // a forced drop), so a late close event can't schedule a second reconnect.
    this.finished = new WeakSet()
    // userId -> { status, since } from Request Guild Members (presences)
    this.presences = new Map()
  }

  get isReady() {
    return this.connected && this.ws?.readyState === WebSocket.OPEN
  }

  // Ask Fluxer for these members' presences (op 8). Results arrive as
  // GUILD_MEMBERS_CHUNK and land in this.presences.
  requestPresences(guildId, userIds) {
    if (!this.isReady || !guildId || !userIds?.length) return
    this._pendingPresenceIds = [...userIds]
    this._send(OP.REQUEST_GUILD_MEMBERS, {
      guild_id: guildId,
      user_ids: userIds.slice(0, 100),
      presences: true,
      limit: 0,
      nonce: 'status',
    })
  }

  // { userId: 'online' | 'offline' | ... } for the ids asked about.
  presenceSnapshot(userIds) {
    const out = {}
    for (const id of userIds) out[id] = this.presences.get(id)?.status || 'offline'
    return out
  }

  async start() {
    this.closed = false
    await this._connect()
  }

  stop() {
    this.closed = true
    clearTimeout(this.watchdog)
    this._clearHeartbeat()
    try { this.ws?.close(1000) } catch {}
  }

  async _connect(resume = false) {
    if (this.closed) return
    let base
    try {
      base = resume && this.resumeUrl ? this.resumeUrl : await getGatewayUrl()
    } catch (err) {
      log(`lookup failed (${err.message}); retrying in 15s`)
      return void setTimeout(() => this._connect(), 15_000)
    }
    const url = `${base}${base.includes('?') ? '&' : '?'}v=1&encoding=json`
    log(`connecting ${resume ? '(resume) ' : ''}${base}`)

    const ws = new WebSocket(url)
    this.ws = ws
    this.connected = false
    ws.addEventListener('message', ev => { if (ws === this.ws) this._onMessage(ev.data, resume) })
    ws.addEventListener('error', () => {})
    ws.addEventListener('close', ev => this._onClose(ws, ev.code, ev.reason))
    // A socket that never opens, or opens but never reaches READY / RESUMED,
    // fires no close event by itself (this left the portal offline for three
    // weeks after a resume on 2026-11-13). Give up on it after 30s.
    clearTimeout(this.watchdog)
    this.watchdog = setTimeout(() => this._drop(ws, 'no READY within 30s'), 30_000)
  }

  // Abandon a socket and reconnect now. close() on a dead TCP link can wait
  // indefinitely for the closing handshake, so don't wait for the close event.
  _drop(ws, why) {
    if (ws !== this.ws || this.finished.has(ws)) return
    log(`${why}; dropping socket`)
    try { ws.close(4900) } catch {}
    this._onClose(ws, 4900, why)
  }

  _onClose(ws, code, reason) {
    if (ws !== this.ws || this.finished.has(ws)) return
    this.finished.add(ws)
    clearTimeout(this.watchdog)
    this._clearHeartbeat()
    this.connected = false
    if (this.closed) return
    const fatal = [4004, 4010, 4011, 4012, 4013, 4014].includes(code)
    log(`socket closed (${code} ${reason || ''})${fatal ? ' — FATAL, not reconnecting' : ''}`)
    if (fatal) { this.emit('fatal', code); return }
    const delay = Math.min(this.reconnectDelay, 30_000)
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000)
    setTimeout(() => this._connect(!!this.sessionId), delay + Math.random() * 500)
  }

  _onMessage(raw, wasResume) {
    let msg
    try { msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString()) } catch { return }
    if (msg.s != null) this.seq = msg.s

    switch (msg.op) {
      case OP.HELLO:
        this._startHeartbeat(msg.d.heartbeat_interval)
        if (wasResume && this.sessionId) {
          this._send(OP.RESUME, { token: config.bot.token, session_id: this.sessionId, seq: this.seq })
        } else {
          this._identify()
        }
        break
      case OP.HEARTBEAT:
        this._send(OP.HEARTBEAT, this.seq)
        break
      case OP.HEARTBEAT_ACK:
        this.awaitingAck = false
        break
      case OP.INVALID_SESSION: {
        log('invalid session, re-identifying')
        this.sessionId = null
        const ws = this.ws
        setTimeout(() => { if (ws === this.ws) this._identify() }, 1500 + Math.random() * 3000)
        break
      }
      case OP.RECONNECT:
        this._drop(this.ws, 'server asked to reconnect')
        break
      case OP.DISPATCH:
        this._onDispatch(msg.t, msg.d)
        break
    }
  }

  _onDispatch(type, d) {
    switch (type) {
      case 'READY':
        clearTimeout(this.watchdog)
        this.reconnectDelay = 1000
        this.connected = true
        this.sessionId = d.session_id || this.sessionId
        this.resumeUrl = d.resume_gateway_url || this.resumeUrl
        this.botUserId = d.user?.id ?? this.botUserId
        log(`READY as ${d.user?.username ?? '?'} (${this.botUserId})`)
        this.emit('ready', d)
        break
      case 'RESUMED':
        clearTimeout(this.watchdog)
        this.reconnectDelay = 1000
        this.connected = true
        log('RESUMED')
        break
      case 'MESSAGE_CREATE':
        if (d.author?.id && d.author.id === this.botUserId) return
        // Crosstalk relays real Discord users through a Fluxer webhook, which
        // always sets author.bot too, so exclude actual bot accounts but let
        // webhook-authored messages (real humans on the other side) through.
        if (d.author?.bot && !d.webhook_id) return
        this.emit('message', d)
        break
      case 'GUILD_MEMBERS_CHUNK': {
        const seen = new Set()
        for (const p of d.presences || []) {
          const id = p.user?.id || p.user_id
          if (id) { this.presences.set(id, { status: p.status || 'online', since: Date.now() }); seen.add(id) }
        }
        // Asked-about members with no presence in the chunk are offline.
        for (const id of this._pendingPresenceIds || []) {
          if (!seen.has(id)) this.presences.set(id, { status: 'offline', since: Date.now() })
        }
        this.emit('presences', this.presences)
        break
      }
      case 'PRESENCE_UPDATE': {
        const id = d.user?.id || d.user_id
        if (id && this.presences.has(id)) this.presences.set(id, { status: d.status || 'offline', since: Date.now() })
        break
      }
    }
  }

  _identify() {
    this._send(OP.IDENTIFY, {
      token: config.bot.token,
      properties: { os: process.platform, browser: 'fightersguild-portal', device: 'fightersguild-portal' },
      presence: { status: 'online', afk: false },
      ignored_events: [
        'TYPING_START',
        'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE',
        'CHANNEL_PINS_UPDATE', 'MESSAGE_REACTION_ADD', 'MESSAGE_REACTION_REMOVE',
        'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'VOICE_STATE_UPDATE',
      ],
    })
  }

  _startHeartbeat(interval) {
    this._clearHeartbeat()
    this.heartbeatStart = setTimeout(() => {
      this.heartbeatStart = null
      this._beat()
      this.heartbeatTimer = setInterval(() => this._beat(), interval)
    }, interval * Math.random())
  }

  _beat() {
    if (this.awaitingAck) {
      this._drop(this.ws, 'heartbeat not acked')
      return
    }
    this.awaitingAck = true
    this._send(OP.HEARTBEAT, this.seq)
  }

  _clearHeartbeat() {
    clearTimeout(this.heartbeatStart)
    this.heartbeatStart = null
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    this.awaitingAck = false
  }

  _send(op, d) {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ op, d }))
      }
    } catch (err) {
      log(`send failed (op ${op}): ${err.message}`)
    }
  }
}
