-- Job post intake: every message sent to a configured intake number lands in a review queue.
CREATE TABLE job_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  phone_number_id TEXT NOT NULL,
  message_ids TEXT NOT NULL DEFAULT '',
  raw_text TEXT NOT NULL DEFAULT '',
  title TEXT, company TEXT, location TEXT, salary TEXT, email TEXT, apply_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','needs_details','approved','rejected')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX job_posts_status ON job_posts(status, id);
CREATE INDEX job_posts_contact ON job_posts(contact_id, status);
