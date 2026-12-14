-- Product catalogues: link products to a Meta (Commerce Manager) catalog, send product messages, take cart orders from WhatsApp.
ALTER TABLE products ADD COLUMN retailer_id TEXT;     -- content ID in the Meta catalog
ALTER TABLE products ADD COLUMN image_url TEXT;
ALTER TABLE products ADD COLUMN currency TEXT;
ALTER TABLE orders ADD COLUMN source TEXT;             -- 'whatsapp' = cart sent from the catalog in WhatsApp
CREATE UNIQUE INDEX products_retailer ON products(retailer_id) WHERE retailer_id IS NOT NULL;
