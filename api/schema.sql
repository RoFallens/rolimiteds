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
-- ranked runs: the question being asked and the clock live here, not in the browser
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, uid INTEGER, score INTEGER DEFAULT 0, lives INTEGER, n INTEGER DEFAULT 0, item INTEGER, line INTEGER, up INTEGER, asked INTEGER, done INTEGER DEFAULT 0, created INTEGER, seen TEXT);
CREATE INDEX IF NOT EXISTS runs_uid ON runs(uid, done);
-- best ranked score per player per week (weeks start Monday, UTC)
CREATE TABLE IF NOT EXISTS ranked (uid INTEGER, week TEXT, score INTEGER, at INTEGER, PRIMARY KEY (uid, week));
CREATE INDEX IF NOT EXISTS ranked_week ON ranked(week, score DESC);
-- game of the day votes, one per account or per network per day
CREATE TABLE IF NOT EXISTS votes (day TEXT, voter TEXT, place INTEGER, PRIMARY KEY (day, voter));
