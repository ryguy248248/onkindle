CREATE TABLE online_users (
  user_id TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
);

CREATE INDEX online_users_last_seen_idx ON online_users (last_seen);
