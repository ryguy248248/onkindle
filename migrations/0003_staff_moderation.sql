CREATE TABLE IF NOT EXISTS bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('account', 'ip')),
  subject TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS bans_subject_idx ON bans (kind, subject);

CREATE TABLE IF NOT EXISTS user_ips (
  user_id TEXT PRIMARY KEY,
  ip TEXT NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS user_ips_ip_idx ON user_ips (ip);
