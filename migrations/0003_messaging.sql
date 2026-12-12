-- Phase 2-4: replies, templates, quick replies, consent, connectors, API keys, broadcasts.
ALTER TABLE contacts ADD COLUMN opted_in INTEGER NOT NULL DEFAULT 0;   -- marketing consent (broadcasts)
ALTER TABLE contacts ADD COLUMN opted_out INTEGER NOT NULL DEFAULT 0;  -- replied STOP
ALTER TABLE contacts ADD COLUMN last_inbound_at TEXT;                   -- for the 24h service window
ALTER TABLE messages ADD COLUMN error TEXT;
ALTER TABLE messages ADD COLUMN broadcast_id INTEGER;
CREATE INDEX messages_out_month ON messages(direction, created_at);

CREATE TABLE templates (            -- mirrors templates approved in Meta WhatsApp Manager
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL DEFAULT 'utility' CHECK(category IN ('utility','marketing','authentication')),
  body TEXT NOT NULL,               -- preview text with {{1}}, {{2}} placeholders
  UNIQUE(name, language)
);
CREATE TABLE quick_replies (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL);

CREATE TABLE connectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT 'message.received,contact.updated',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE deliveries (           -- durable outbox for connector webhooks
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connector_id INTEGER NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
  event TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
  next_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX deliveries_due ON deliveries(status, next_at);

CREATE TABLE api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0, last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE broadcasts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, template_id INTEGER NOT NULL REFERENCES templates(id),
  params TEXT NOT NULL DEFAULT '[]', tag_id INTEGER, stage TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sending','done','stopped')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE broadcast_recipients (
  broadcast_id INTEGER NOT NULL REFERENCES broadcasts(id),
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  status TEXT NOT NULL DEFAULT 'pending',
  PRIMARY KEY (broadcast_id, contact_id)
);

-- Phase 5 extras
ALTER TABLE contacts ADD COLUMN closed INTEGER NOT NULL DEFAULT 0;      -- conversation marked done; new inbound reopens
ALTER TABLE contacts ADD COLUMN follow_up_at TEXT;                      -- reminder date
ALTER TABLE contacts ADD COLUMN last_auto_reply_at TEXT;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
