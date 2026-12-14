-- WhatsApp calling from the browser (WebRTC softphone): call signalling state and per-contact call permission.
ALTER TABLE calls ADD COLUMN phone_number_id TEXT;
ALTER TABLE calls ADD COLUMN sdp_offer TEXT;
ALTER TABLE calls ADD COLUMN sdp_answer TEXT;
ALTER TABLE calls ADD COLUMN answered_at TEXT;
ALTER TABLE calls ADD COLUMN ended_at TEXT;
ALTER TABLE contacts ADD COLUMN call_permission_until TEXT;   -- set when the customer accepts a call permission request
CREATE INDEX calls_wa ON calls(wa_call_id);
