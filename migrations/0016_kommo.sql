-- Kommo-style sales (round 12): multiple pipelines with custom stages, deal records with won/lost + loss reasons,
-- stage automations ("digital pipeline"), unsorted incoming leads, sales goals, public booking pages.
CREATE TABLE pipelines (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE pipeline_stages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, pipeline_id INTEGER NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'open' CHECK(kind IN ('open','won','lost')),
  probability INTEGER NOT NULL DEFAULT 0,   -- % used for the weighted forecast
  rot_days INTEGER                          -- a deal idle in this stage longer than this is "rotting"
);
CREATE INDEX stages_pipe ON pipeline_stages(pipeline_id, sort);
CREATE TABLE deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id),
  pipeline_id INTEGER NOT NULL REFERENCES pipelines(id), stage_id INTEGER REFERENCES pipeline_stages(id),
  title TEXT NOT NULL, value REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('unsorted','open','won','lost')),
  loss_reason TEXT, assigned_to INTEGER REFERENCES admin_users(id), source TEXT,
  stage_entered_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT
);
CREATE INDEX deals_stage ON deals(pipeline_id, status, stage_id);
CREATE INDEX deals_contact ON deals(contact_id);
CREATE TABLE stage_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, stage_id INTEGER NOT NULL REFERENCES pipeline_stages(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('send_text','send_template','task','tag','assign','webhook')),
  value TEXT,                               -- text / template id / task title / tag name / user id
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE loss_reasons (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
CREATE TABLE sales_goals (user_id INTEGER NOT NULL REFERENCES admin_users(id), month TEXT NOT NULL, target REAL NOT NULL, PRIMARY KEY (user_id, month));
CREATE TABLE booking_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, intro TEXT,
  minutes INTEGER NOT NULL DEFAULT 30, days TEXT NOT NULL DEFAULT '1,2,3,4,5', -- 0=Sun..6=Sat
  start_hour INTEGER NOT NULL DEFAULT 9, end_hour INTEGER NOT NULL DEFAULT 17, tz_offset INTEGER NOT NULL DEFAULT 240, -- minutes east of UTC (Dubai = 240)
  assigned_to INTEGER, pipeline_id INTEGER, active INTEGER NOT NULL DEFAULT 1, bookings INTEGER NOT NULL DEFAULT 0
);
INSERT INTO pipelines (name) VALUES ('Sales');
INSERT INTO pipeline_stages (pipeline_id, name, sort, kind, probability, rot_days) VALUES
  (1, 'New', 1, 'open', 10, 2), (1, 'Qualified', 2, 'open', 30, 5), (1, 'Proposal', 3, 'open', 60, 7), (1, 'Negotiation', 4, 'open', 80, 7),
  (1, 'Won', 5, 'won', 100, NULL), (1, 'Lost', 6, 'lost', 0, NULL);
INSERT INTO loss_reasons (name) VALUES ('Price too high'), ('Chose a competitor'), ('No reply'), ('Not a fit'), ('Timing');
