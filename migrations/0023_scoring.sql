-- AI conversation scoring: a quality score per conversation (AI when configured, rule-based otherwise).
CREATE TABLE conversation_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  agent TEXT,                   -- agent who sent most replies
  score INTEGER NOT NULL,       -- 0-100
  sentiment TEXT,               -- positive | neutral | negative
  resolved INTEGER,
  summary TEXT, coaching TEXT, criteria_json TEXT,
  method TEXT NOT NULL,         -- ai | rules
  messages INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX conversation_scores_contact ON conversation_scores(contact_id, id);
