-- respond.io-style features: ad attribution, teams, closing categories, workflows, knowledge base, sync log, Telegram channel.
ALTER TABLE contacts ADD COLUMN source TEXT;            -- 'ctwa_ad', 'post', 'telegram' ... first known source
ALTER TABLE contacts ADD COLUMN ad_id TEXT;
ALTER TABLE contacts ADD COLUMN ad_headline TEXT;
ALTER TABLE contacts ADD COLUMN team_id INTEGER;
ALTER TABLE contacts ADD COLUMN channel TEXT NOT NULL DEFAULT 'whatsapp';
ALTER TABLE contacts ADD COLUMN close_category TEXT;
ALTER TABLE contacts ADD COLUMN close_note TEXT;
CREATE TABLE ad_referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL, source_type TEXT, source_id TEXT, source_url TEXT,
  headline TEXT, body TEXT, ctwa_clid TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ad_referrals_src ON ad_referrals(source_id);
CREATE TABLE teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'support', -- sales | support | other
  keywords TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE team_members (team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, PRIMARY KEY (team_id, user_id));
CREATE TABLE workflows (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, trigger TEXT NOT NULL, steps_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, workflow_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, step INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running', resume_at TEXT, log_json TEXT NOT NULL DEFAULT '[]', data_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT
);
CREATE INDEX workflow_runs_due ON workflow_runs(status, resume_at);
CREATE TABLE kb_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, source_url TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, contact_id INTEGER, status TEXT NOT NULL, detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
