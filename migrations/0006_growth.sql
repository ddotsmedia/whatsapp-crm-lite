-- Round 4: chatbot flows, deals, sequences.
CREATE TABLE flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  trigger_keyword TEXT,                 -- exact keyword that starts the flow (case-insensitive); NULL = manual only
  steps TEXT NOT NULL,                  -- JSON: [{id, text, options:[{label, next}], tag?, stage?, assign?, handoff?}]
  active INTEGER NOT NULL DEFAULT 1,
  runs INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE contacts ADD COLUMN flow_id INTEGER;     -- active flow for this contact
ALTER TABLE contacts ADD COLUMN flow_step TEXT;
ALTER TABLE contacts ADD COLUMN deal_value REAL;

CREATE TABLE sequences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  steps TEXT NOT NULL,                  -- JSON: [{delay_hours, text?, template_id?, params?}]
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE sequence_enrollments (
  sequence_id INTEGER NOT NULL REFERENCES sequences(id),
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sequence_id, contact_id)
);
ALTER TABLE scheduled_messages ADD COLUMN sequence_id INTEGER;
