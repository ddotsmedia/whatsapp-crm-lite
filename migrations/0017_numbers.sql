-- Multiple WhatsApp numbers managed in the app (in addition to ALLOWED_PHONE_NUMBER_IDS in config).
CREATE TABLE wa_numbers (
  phone_number_id TEXT PRIMARY KEY,
  label TEXT,
  display_phone TEXT,
  waba_id TEXT,
  access_token TEXT,            -- optional per-number token; falls back to WHATSAPP_ACCESS_TOKEN
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
