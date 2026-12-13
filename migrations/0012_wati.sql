-- WATI-style features: Instagram/Messenger channels with comment auto-replies, Shopify/WooCommerce order notifications and cart recovery.
CREATE TABLE comment_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, keyword TEXT NOT NULL, reply TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'any',             -- any | instagram | messenger
  active INTEGER NOT NULL DEFAULT 1, hits INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE notification_rules (                   -- store event -> approved template
  event TEXT PRIMARY KEY,                           -- order_created | order_fulfilled | order_cancelled | cart_abandoned
  template_id INTEGER NOT NULL, params TEXT NOT NULL DEFAULT '["name"]', active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE store_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, event TEXT NOT NULL, external_id TEXT NOT NULL,
  contact_id INTEGER, status TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(platform, event, external_id)
);
CREATE TABLE carts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, external_id TEXT NOT NULL, contact_id INTEGER NOT NULL,
  url TEXT, total TEXT, status TEXT NOT NULL DEFAULT 'open',  -- open | reminded | converted | recovered
  remind_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(platform, external_id)
);
CREATE INDEX carts_due ON carts(status, remind_at);
