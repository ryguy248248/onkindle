CREATE TABLE IF NOT EXISTS dm_typing (
  user_id TEXT NOT NULL,
  partner_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, partner_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_typing_partner ON dm_typing(partner_id, updated_at);

CREATE TABLE IF NOT EXISTS dm_reactions (
  message_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_reactions_message ON dm_reactions(message_id);

ALTER TABLE user_profiles ADD COLUMN profile_accent TEXT NOT NULL DEFAULT 'classic';
ALTER TABLE user_profiles ADD COLUMN profile_banner TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id TEXT PRIMARY KEY,
  dms INTEGER NOT NULL DEFAULT 1,
  neighborhood INTEGER NOT NULL DEFAULT 1,
  guestbook INTEGER NOT NULL DEFAULT 1,
  updates INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS dm_pins (
  user_id TEXT NOT NULL,
  partner_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, partner_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_pins_user ON dm_pins(user_id, created_at);
