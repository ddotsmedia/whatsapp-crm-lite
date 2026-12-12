-- Senders (employers). sender_key = BSUID (from_user_id) when present, else phone.
CREATE TABLE employers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_number_id TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  sender_phone TEXT,
  display_name TEXT,
  username TEXT,
  company_name TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','verified','blocked')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(phone_number_id, sender_key)
);

CREATE TABLE inbound_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_number_id TEXT NOT NULL,
  wa_message_id TEXT NOT NULL,
  employer_id INTEGER REFERENCES employers(id),
  message_type TEXT NOT NULL,
  body TEXT,
  media_id TEXT,
  media_mime TEXT,
  media_filename TEXT,
  sent_at TEXT,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  raw_json TEXT,
  UNIQUE(phone_number_id, wa_message_id)
);

CREATE TABLE job_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_message_id INTEGER NOT NULL REFERENCES inbound_messages(id),
  draft_index INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN (
    'pending','needs_details','approved','publishing','published','rejected','duplicate','publish_failed')),
  target TEXT,
  title TEXT, company_name TEXT, description TEXT, location TEXT, category TEXT, job_type TEXT,
  salary_min REAL, salary_max REAL, salary_currency TEXT, experience TEXT,
  public_contact_phone TEXT, public_contact_email TEXT, application_url TEXT, closing_date TEXT,
  missing_fields TEXT, flags TEXT, admin_notes TEXT,
  approved_by TEXT, approved_at TEXT,
  published_job_id TEXT, published_url TEXT, publish_error TEXT, publish_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(inbound_message_id, draft_index)
);
CREATE INDEX submissions_review_queue ON job_submissions(status, created_at);

CREATE TABLE moderation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES job_submissions(id),
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX moderation_by_submission ON moderation_events(submission_id);

CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reviewer' CHECK(role IN ('reviewer','admin')),
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  expires_at TEXT NOT NULL
);
