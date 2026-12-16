-- Widen image URL columns from VARCHAR(255/500) to TEXT so long CDN URLs
-- and compressed inline Data URIs (when cloud storage is not configured) never fail.

ALTER TABLE IF EXISTS users ALTER COLUMN avatar_url TYPE TEXT;
ALTER TABLE IF EXISTS recipes ALTER COLUMN image_url TYPE TEXT;
ALTER TABLE IF EXISTS blog_posts ALTER COLUMN image_url TYPE TEXT;
ALTER TABLE IF EXISTS products ALTER COLUMN image_url TYPE TEXT;
ALTER TABLE IF EXISTS product_bundles ALTER COLUMN image_url TYPE TEXT;
