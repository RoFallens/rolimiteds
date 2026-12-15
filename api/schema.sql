CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,      -- Roblox user id
  name TEXT, display TEXT, avatar TEXT,
  points INTEGER DEFAULT 0,
  og INTEGER,                  -- best "How OG are you?" score, 0-100
  value INTEGER, rap INTEGER,  -- inventory value and RAP from Rolimons
  private INTEGER DEFAULT 0,   -- inventory is private
  value_at INTEGER,            -- when value was last checked (unix seconds)
  last_score INTEGER,
  created INTEGER
);
CREATE INDEX IF NOT EXISTS users_points ON users(points DESC);
CREATE INDEX IF NOT EXISTS users_value ON users(value DESC);
CREATE INDEX IF NOT EXISTS users_og ON users(og DESC);
CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY, words TEXT, created INTEGER);
