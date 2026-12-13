-- Round 7: consent log, push alerts, appointments, payment links, template status, costs, forms, A/B broadcasts, calls.
CREATE TABLE consent_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  action TEXT NOT NULL,              -- opt_in, opt_out, opt_in_removed, opt_out_removed
  source TEXT NOT NULL,              -- keyword (customer replied STOP/START) or team (app, API, import)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX consent_contact ON consent_log(contact_id);
-- Every consent change is logged, whoever makes it.
CREATE TRIGGER consent_change AFTER UPDATE OF opted_in, opted_out ON contacts
WHEN OLD.opted_in IS NOT NEW.opted_in OR OLD.opted_out IS NOT NEW.opted_out
BEGIN
  INSERT INTO consent_log (contact_id, action, source)
  SELECT NEW.id, a, CASE
    WHEN b IN ('stop', 'unsubscribe') AND a IN ('opt_out', 'opt_in_removed') THEN 'keyword'
    WHEN b = 'start' AND a = 'opt_out_removed' THEN 'keyword' ELSE 'team' END
  FROM (SELECT CASE WHEN NEW.opted_out > OLD.opted_out THEN 'opt_out' WHEN NEW.opted_out < OLD.opted_out THEN 'opt_out_removed' END AS a
        UNION ALL SELECT CASE WHEN NEW.opted_in > OLD.opted_in THEN 'opt_in' WHEN NEW.opted_in < OLD.opted_in THEN 'opt_in_removed' END)
    LEFT JOIN (SELECT lower(trim(COALESCE(body, ''))) AS b FROM messages WHERE contact_id = NEW.id AND direction = 'in' AND julianday(created_at) >= julianday('now', '-2 minutes') ORDER BY id DESC LIMIT 1) ON 1
  WHERE a IS NOT NULL;
END;
CREATE TABLE push_subs (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES admin_users(id),
  sub_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,            -- ISO time (UTC)
  minutes INTEGER NOT NULL DEFAULT 30,
  status TEXT NOT NULL DEFAULT 'booked' CHECK(status IN ('booked','confirmed','cancelled','done','no_show')),
  note TEXT, assigned_to INTEGER, reminded INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX appt_time ON appointments(starts_at);
CREATE TABLE payment_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  order_id INTEGER, amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'AED', description TEXT,
  provider TEXT NOT NULL DEFAULT 'demo', url TEXT NOT NULL, provider_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','cancelled')),
  paid_at TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE templates ADD COLUMN status TEXT NOT NULL DEFAULT 'LOCAL';   -- APPROVED, PENDING, REJECTED, PAUSED, DISABLED or LOCAL (not synced)
ALTER TABLE templates ADD COLUMN meta_id TEXT;
ALTER TABLE templates ADD COLUMN reason TEXT;
ALTER TABLE templates ADD COLUMN synced_at TEXT;
ALTER TABLE messages ADD COLUMN category TEXT;     -- marketing, utility, authentication, service
ALTER TABLE messages ADD COLUMN cost REAL;         -- estimated cost from the rate table
CREATE TABLE wa_forms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, body TEXT NOT NULL, cta TEXT NOT NULL DEFAULT 'Open form',
  fields_json TEXT NOT NULL DEFAULT '[]',    -- [{"name":"email","label":"Email","type":"email","required":true}]
  meta_flow_id TEXT, save_to_contact INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE form_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  form_id INTEGER NOT NULL REFERENCES wa_forms(id),
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  data_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE broadcasts ADD COLUMN template_b_id INTEGER;
ALTER TABLE broadcasts ADD COLUMN params_b TEXT NOT NULL DEFAULT '[]';
ALTER TABLE broadcasts ADD COLUMN split_b INTEGER NOT NULL DEFAULT 50;   -- % of recipients that get variant B
ALTER TABLE broadcast_recipients ADD COLUMN variant TEXT NOT NULL DEFAULT 'A';
CREATE TABLE calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER REFERENCES contacts(id),
  wa_call_id TEXT, direction TEXT NOT NULL, status TEXT NOT NULL,
  seconds INTEGER, by_user TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
