-- Standalone CRM: replaces the job-intake tables with contacts + conversations.
DROP TABLE IF EXISTS moderation_events;
DROP TABLE IF EXISTS job_submissions;
DROP TABLE IF EXISTS inbound_messages;
DROP TABLE IF EXISTS employers;

CREATE TABLE contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_number_id TEXT NOT NULL,          -- our WhatsApp number the contact talks to
  wa_user_id TEXT NOT NULL,               -- BSUID when present, else phone
  phone TEXT, name TEXT, username TEXT, email TEXT, company TEXT, notes TEXT,
  stage TEXT NOT NULL DEFAULT 'new',
  assigned_to INTEGER REFERENCES admin_users(id),
  blocked INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(phone_number_id, wa_user_id)
);
CREATE INDEX contacts_recent ON contacts(last_message_at DESC);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  phone_number_id TEXT NOT NULL,
  wa_message_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('in','out')),
  type TEXT NOT NULL,
  body TEXT, media_id TEXT, media_mime TEXT, media_filename TEXT,
  status TEXT,                            -- outbound delivery status (phase 2)
  sent_by INTEGER REFERENCES admin_users(id),
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  raw_json TEXT,
  UNIQUE(phone_number_id, wa_message_id)
);
CREATE INDEX messages_by_contact ON messages(contact_id, id);

CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT '#128c7e');
CREATE TABLE contact_tags (
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (contact_id, tag_id)
);
CREATE INDEX contact_tags_by_tag ON contact_tags(tag_id);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER REFERENCES contacts(id),
  user_email TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX activity_by_contact ON activity(contact_id, id);
-- admin_users.role: 'admin' or 'reviewer' (shown as "agent").
