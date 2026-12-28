-- Game servers: an optional one-click join target (steam://, minecraft://, http…)
ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS connect_url TEXT NOT NULL DEFAULT '';
