import { config } from '../config.js'
import { GatewayClient } from './gateway.js'

const log = (...a) => console.log(new Date().toISOString(), '[bot]', ...a)

let client = null

// The Portal bot's live connection to the chat server. It only listens: the status board
// reads the realtime service's health and the guild bots' presences from it.
export function startGateway() {
  if (!config.bot.token) { log('no PORTAL_BOT_TOKEN, so no link to the chat server'); return }
  client = new GatewayClient()
  client.on('ready', () => log('connected'))
  client.on('fatal', code => log(`gateway fatal (${code}), offline until restart`))
  client.start().catch(e => log('start failed:', e.message))
}

export function gateway() {
  return client
}
