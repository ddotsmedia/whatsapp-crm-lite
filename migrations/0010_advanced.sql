-- Optional advanced features (all off by default): media archive, voice transcripts, image OCR.
ALTER TABLE messages ADD COLUMN media_key TEXT;
ALTER TABLE messages ADD COLUMN transcript TEXT;
ALTER TABLE messages ADD COLUMN ocr_text TEXT;
ALTER TABLE messages ADD COLUMN enriched_at TEXT;
CREATE INDEX messages_enrich ON messages(enriched_at) WHERE media_id IS NOT NULL AND direction = 'in';
