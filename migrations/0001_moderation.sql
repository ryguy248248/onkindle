ALTER TABLE users ADD COLUMN last_ip TEXT;

CREATE TABLE bans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('account', 'ip')),
  subject TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE INDEX bans_subject_idx ON bans (kind, subject);
