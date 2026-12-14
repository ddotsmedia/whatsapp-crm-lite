-- WhatsApp Business App coexistence: messages sent from the phone app (echoes) and synced chat history.
ALTER TABLE messages ADD COLUMN origin TEXT;   -- NULL = this app/API, 'phone' = sent from the WhatsApp Business App, 'history' = imported history
