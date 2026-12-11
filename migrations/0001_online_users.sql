CREATE TABLE IF NOT EXISTS online_users (
  user_id TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS online_users_last_seen_idx ON online_users (last_seen);
