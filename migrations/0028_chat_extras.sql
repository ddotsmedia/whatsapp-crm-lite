-- Quoted replies, reactions, locations, staff availability and WhatsApp setup health.
ALTER TABLE messages ADD COLUMN reply_to_wa_id TEXT;
ALTER TABLE messages ADD COLUMN reaction_in TEXT;
ALTER TABLE messages ADD COLUMN reaction_out TEXT;
ALTER TABLE messages ADD COLUMN latitude REAL;
ALTER TABLE messages ADD COLUMN longitude REAL;
ALTER TABLE admin_users ADD COLUMN available INTEGER NOT NULL DEFAULT 1;
ALTER TABLE admin_users ADD COLUMN max_open INTEGER NOT NULL DEFAULT 0; -- 0 = no limit
ALTER TABLE contacts ADD COLUMN waiting_assign INTEGER NOT NULL DEFAULT 0; -- nobody was free; assign when someone is
CREATE TABLE wa_health (key TEXT PRIMARY KEY, at TEXT NOT NULL, detail TEXT);
