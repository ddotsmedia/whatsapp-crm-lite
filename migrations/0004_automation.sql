-- Round 2: keyword auto-replies, scheduled messages, saved views.
CREATE TABLE auto_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword TEXT NOT NULL,
  match TEXT NOT NULL DEFAULT 'contains' CHECK(match IN ('contains','exact')),
  reply TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  hits INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE scheduled_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  body TEXT, template_id INTEGER, params TEXT,
  send_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending, sending, sent, failed, cancelled
  error TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX scheduled_due ON scheduled_messages(status, send_at);
CREATE TABLE saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  name TEXT NOT NULL, query TEXT NOT NULL
);
