-- Two-factor login, macros, @mentions, per-number service-message allowance.
ALTER TABLE admin_users ADD COLUMN totp_secret TEXT;
ALTER TABLE admin_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;   -- a code can't be used twice
ALTER TABLE admin_users ADD COLUMN totp_recovery TEXT NOT NULL DEFAULT '[]';    -- SHA-256 hashes of unused recovery codes
ALTER TABLE admin_users ADD COLUMN totp_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN totp_locked_until TEXT;
CREATE TABLE login_challenges (                      -- social sign-in done, code still needed
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE macros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  actions_json TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL REFERENCES internal_notes(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  by_email TEXT NOT NULL,
  read_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX mentions_user ON mentions(user_id, read_at);
CREATE INDEX messages_service ON messages(phone_number_id, created_at) WHERE direction = 'out' AND category = 'service';
