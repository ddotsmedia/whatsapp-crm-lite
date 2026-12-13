-- Whapi-style store flows (round 11): COD order confirmation by button reply, delayed review requests.
CREATE TABLE order_confirmations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, external_id TEXT NOT NULL, contact_id INTEGER NOT NULL,
  order_name TEXT, total TEXT,
  status TEXT NOT NULL DEFAULT 'pending',           -- pending | confirmed | cancelled | expired
  store_sync TEXT,                                   -- result of tagging/cancelling in the store (or 'skipped')
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, answered_at TEXT, UNIQUE(platform, external_id)
);
CREATE INDEX order_conf_contact ON order_confirmations(contact_id, status);
CREATE TABLE review_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, external_id TEXT NOT NULL, contact_id INTEGER NOT NULL,
  order_name TEXT, status TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled | sent | cancelled | failed
  send_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(platform, external_id)
);
CREATE INDEX review_due ON review_requests(status, send_at);
ALTER TABLE messages ADD COLUMN flow TEXT;             -- store flow that sent it (order_created, cart_abandoned, review_request...)
