-- Every member gets a colour of their own (lib/membercolor.js turns the number into one).
-- Numbers are handed out in joining order, with no gaps, so the colours stay far apart.
ALTER TABLE users ADD COLUMN color_index INTEGER;

UPDATE users u SET color_index = r.n
FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) - 1 AS n FROM users) r
WHERE r.id = u.id;

-- New members: the next number, whichever way the row is created (sign-in or the mission
-- bot). The lock keeps two people who join in the same moment from sharing one.
CREATE FUNCTION users_assign_color() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.color_index IS NULL THEN
    PERFORM pg_advisory_xact_lock(723000010);
    SELECT coalesce(max(color_index), -1) + 1 INTO NEW.color_index FROM users;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER users_assign_color BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION users_assign_color();
