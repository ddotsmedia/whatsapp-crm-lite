-- AI voice agent: answers WhatsApp calls with a realtime speech model; transcript and summary are kept on the call.
ALTER TABLE calls ADD COLUMN ai_call_id TEXT;
ALTER TABLE calls ADD COLUMN transcript TEXT;
