-- Self sign-up and social sign-in. New accounts are disabled + pending until an admin approves them.
ALTER TABLE admin_users ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
CREATE TABLE oauth_identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (provider, subject)
);
