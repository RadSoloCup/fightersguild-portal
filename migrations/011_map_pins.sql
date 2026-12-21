-- Pins: spots members mark on the launcher's star maps for the whole guild to see. A pin is a
-- point in one of the map's own views: a system (body = '') or the surface chart of a planet
-- or moon (body = its key), with the map's own coordinates for that view. Kept until removed.
CREATE TABLE map_pins (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sys         TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  x           DOUBLE PRECISION NOT NULL,
  y           DOUBLE PRECISION NOT NULL,
  near        TEXT NOT NULL DEFAULT '',     -- the place the pin was dropped on, if it was on one
  label       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX map_pins_user ON map_pins (user_id);
