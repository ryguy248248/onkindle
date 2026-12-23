CREATE TABLE IF NOT EXISTS arcade_profiles (
  user_id TEXT PRIMARY KEY,
  xp INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS arcade_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  game TEXT NOT NULL,
  score INTEGER NOT NULL,
  score_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, game, score_date)
);
CREATE INDEX IF NOT EXISTS idx_arcade_scores_leaderboard ON arcade_scores(score_date, game, score DESC);
CREATE TABLE IF NOT EXISTS arcade_claims (
  user_id TEXT NOT NULL,
  claim_date TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 25,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, claim_date)
);
CREATE TABLE IF NOT EXISTS arcade_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  challenger_id TEXT NOT NULL,
  challenged_id TEXT NOT NULL,
  game TEXT NOT NULL,
  target_score INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  completed_score INTEGER,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_arcade_challenges_users ON arcade_challenges(challenged_id, status, created_at);
