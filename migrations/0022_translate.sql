-- Live translation: detected customer language and per-message translation (inbound: into the team language; outbound: the agent's original text).
ALTER TABLE contacts ADD COLUMN language TEXT;
ALTER TABLE messages ADD COLUMN translation TEXT;
