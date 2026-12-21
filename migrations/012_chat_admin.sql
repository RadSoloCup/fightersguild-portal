-- Admin rights that come from the chat server: its owner, anyone with the Staff badge, and
-- anyone holding a server role with the Administrator permission. The Portal reads this with
-- its bot at sign-in and at every membership check, so it follows the chat server both ways.
-- `is_admin` stays what it was: admin granted in the Portal itself (PORTAL_ADMIN_IDS, or
-- "Make admin" on the Members page). A member is an admin when either is set.
ALTER TABLE users ADD COLUMN chat_admin BOOLEAN NOT NULL DEFAULT FALSE;
