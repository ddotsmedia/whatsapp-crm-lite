-- SleekFlow-style features: tickets, coupons, web lead forms, website live chat, birthday/date + restock messages.
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id), subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',              -- open | pending | solved | closed
  priority TEXT NOT NULL DEFAULT 'normal',          -- low | normal | high | urgent
  assigned_to INTEGER, created_by TEXT, solved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX tickets_contact ON tickets(contact_id);
CREATE TABLE coupon_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, discount TEXT NOT NULL, prefix TEXT NOT NULL DEFAULT 'SAVE',
  expires_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE coupon_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL REFERENCES coupon_campaigns(id), code TEXT NOT NULL UNIQUE,
  contact_id INTEGER NOT NULL, issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, redeemed_at TEXT, UNIQUE(campaign_id, contact_id)
);
CREATE TABLE lead_forms (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, intro TEXT,
  tag_id INTEGER, template_id INTEGER, thank_you TEXT, active INTEGER NOT NULL DEFAULT 1, submissions INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE lifecycle_rules (                       -- kind 'date': yearly message on a custom date field; kind 'restock': back-in-stock
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, field TEXT, template_id INTEGER NOT NULL,
  params TEXT NOT NULL DEFAULT '["name"]', active INTEGER NOT NULL DEFAULT 1, last_run TEXT
);
CREATE TABLE lifecycle_sends (rule_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, period TEXT NOT NULL, PRIMARY KEY (rule_id, contact_id, period));
ALTER TABLE products ADD COLUMN stock INTEGER;
CREATE TABLE restock_waitlist (
  product_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, notified_at TEXT,
  PRIMARY KEY (product_id, contact_id)
);
CREATE TABLE webchat_sessions (token_hash TEXT PRIMARY KEY, contact_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen TEXT);
