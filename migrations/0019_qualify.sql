-- Lead qualification: scoring rules, a question bot for new contacts, and a score/grade on each contact.
ALTER TABLE contacts ADD COLUMN lead_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contacts ADD COLUMN lead_grade TEXT;            -- hot | warm | cold
CREATE TABLE score_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,          -- keyword | tag | field | stage | messages | answer
  match TEXT NOT NULL,         -- keyword text, tag name, field name, stage, min inbound messages, or "field=value"
  points INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE qualify_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sort INTEGER NOT NULL DEFAULT 0,
  question TEXT NOT NULL,
  field TEXT NOT NULL,          -- name, email, company or a custom field key
  choices TEXT                 -- optional "a|b|c": shown as numbered options, answer saved as the choice
);
CREATE TABLE qualify_state (contact_id INTEGER PRIMARY KEY REFERENCES contacts(id), step INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
