import { config } from '../config.js'
import { many, query } from '../db.js'
import { refresh, isGuildMember, memberByBot, userinfo } from '../auth/oauth.js'
import { encryptToken, decryptToken } from './crypto.js'

// Periodically re-verify that Portal users are still in the Fighters Guild
// server. On leaving, mark the user revoked (loadUser then kills their session)
// and drop their stored tokens.
export async function sweepMembership() {
  const stale = await many(
    `SELECT t.user_id, t.refresh_token
     FROM oauth_tokens t JOIN users u ON u.id = t.user_id
     WHERE u.revoked_at IS NULL
       AND u.membership_checked_at < now() - ($1 || ' seconds')::interval
     ORDER BY u.membership_checked_at
     LIMIT 50`,
    [String(config.session.recheckSeconds)],
  )

  for (const row of stale) {
    try {
      let stored
      try {
        stored = decryptToken(row.refresh_token)
      } catch {
        // Undecryptable (e.g. the encryption key was rotated). Drop the token
        // row — the user re-authorises silently on their next visit — and don't
        // revoke them or spam errors.
        await query('DELETE FROM oauth_tokens WHERE user_id = $1', [row.user_id])
        await query('UPDATE users SET membership_checked_at = now() WHERE id = $1', [row.user_id])
        continue
      }
      const tok = await refresh(stored)
      // The chat server hands out a new refresh token with every refresh and the old one stops
      // working. Keep the new one before anything else can go wrong: losing it here used to
      // leave the old one behind, and the next sweep then took "that token is dead" to mean
      // the member was gone and signed them out.
      await query(
        `UPDATE oauth_tokens SET refresh_token = $2, access_expires_at = now() + ($3 || ' seconds')::interval, updated_at = now() WHERE user_id = $1`,
        [row.user_id, encryptToken(tok.refresh_token), String(tok.expires_in || 3600)],
      )
      const ok = await isGuildMember(tok.access_token)
      if (ok) {
        // Also pull the current profile so avatars/names track the chat app.
        let profile = null
        try { profile = await userinfo(tok.access_token) } catch {}
        if (profile) {
          await query(
            `UPDATE users SET username = $2, global_name = $3, avatar = $4,
               membership_checked_at = now() WHERE id = $1`,
            [row.user_id, profile.username, profile.global_name ?? null, profile.avatar ?? null],
          )
        } else {
          await query(`UPDATE users SET membership_checked_at = now() WHERE id = $1`, [row.user_id])
        }
        await syncChatAdmin(row.user_id)
      } else {
        await revokeUser(row.user_id, 'left guild')
      }
    } catch (e) {
      // Only a refresh token Fluxer itself calls dead means they're gone.
      // Matching any 4xx here was too broad — a rate limit (429) or a
      // momentarily wrong client secret (401) during rotation would 4xx
      // every row in the sweep and mass-revoke everyone, not just the one
      // account whose token actually expired/was revoked upstream.
      if (/→ 4\d\d.*"error"\s*:\s*"invalid_grant"/.test(e.message)) {
        // A dead token says nothing about the member (a refresh whose answer got lost on the
        // way leaves one behind). Ask with the bot whether they are still in the guild.
        const seen = await memberByBot(row.user_id)
        const still = seen ? seen.member : null
        if (still === true) {
          console.log(new Date().toISOString(), `sign-in token of ${row.user_id} is dead but they are still in the guild: access kept`)
          await query('DELETE FROM oauth_tokens WHERE user_id = $1', [row.user_id])
          await query('UPDATE users SET membership_checked_at = now() WHERE id = $1', [row.user_id])
          await syncChatAdmin(row.user_id, seen)
        } else if (still === false) {
          await revokeUser(row.user_id, 'token revoked, not in the guild')
        } else if (!config.bot.token) {
          await revokeUser(row.user_id, 'token revoked')
        } else {
          console.error('membership sweep:', row.user_id, 'token dead and the bot could not tell; trying again next time')
        }
      } else {
        console.error('membership sweep:', row.user_id, e.message)
      }
    }
  }
}

// Members with no stored sign-in token (it died, or could not be read) are checked with the
// bot alone, so that leaving the guild still ends their access.
export async function sweepWithoutToken() {
  if (!config.bot.token) return
  const stale = await many(
    `SELECT u.id FROM users u
     WHERE u.revoked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.user_id = u.id)
       AND u.membership_checked_at < now() - ($1 || ' seconds')::interval
     ORDER BY u.membership_checked_at
     LIMIT 50`,
    [String(config.session.recheckSeconds)],
  )
  for (const row of stale) {
    const seen = await memberByBot(row.id)
    if (seen?.member === true) {
      await query('UPDATE users SET membership_checked_at = now() WHERE id = $1', [row.id])
      await syncChatAdmin(row.id, seen)
    } else if (seen?.member === false) await revokeUser(row.id, 'left guild')
  }
}

/**
 * Admin that comes from the chat server (its owner, the Staff badge, a role with Administrator):
 * kept in step both ways. Left alone when the chat server could not say.
 */
export async function syncChatAdmin(userId, seen) {
  const now = seen ?? await memberByBot(userId)
  if (!now?.member || typeof now.chatAdmin !== 'boolean') return
  await query('UPDATE users SET chat_admin = $2 WHERE id = $1 AND chat_admin IS DISTINCT FROM $2', [userId, now.chatAdmin])
}

async function revokeUser(userId, why) {
  console.log(new Date().toISOString(), `revoking portal access for ${userId} (${why})`)
  await query('UPDATE users SET revoked_at = now() WHERE id = $1', [userId])
  await query('DELETE FROM oauth_tokens WHERE user_id = $1', [userId])
}
