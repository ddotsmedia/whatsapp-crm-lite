-- Temporary admin/agent logins: a throwaway user that expires, signed in by a one-time link.
ALTER TABLE admin_users ADD COLUMN expires_at TEXT;
ALTER TABLE admin_users ADD COLUMN created_by TEXT;
CREATE TABLE temp_logins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  label TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  used_at TEXT, used_ip TEXT, revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
