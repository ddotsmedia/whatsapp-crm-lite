-- Round 3: custom fields, satisfaction survey, internal notes.
ALTER TABLE contacts ADD COLUMN custom_json TEXT NOT NULL DEFAULT '{}';
CREATE TABLE csat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 3),   -- 3 good, 2 okay, 1 bad
  agent_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE internal_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  user_email TEXT NOT NULL, body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX notes_by_contact ON internal_notes(contact_id);
