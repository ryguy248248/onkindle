CREATE TABLE IF NOT EXISTS neighborhood_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  author TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS neighborhood_posts_created_at_idx ON neighborhood_posts (created_at);

