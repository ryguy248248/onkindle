ALTER TABLE notification_preferences ADD COLUMN follows INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN friends INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN mentions INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, is_read, created_at DESC);
