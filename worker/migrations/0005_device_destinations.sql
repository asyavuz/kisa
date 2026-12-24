-- Kısa: a link's own destinations for iPhone and Android visitors, and the store page of a mobile
-- app, for visitors who don't have it. See docs/decisions.md §2 ("Device destinations").
ALTER TABLE mobile_apps ADD COLUMN store_url TEXT CHECK (store_url IS NULL OR length(store_url) <= 2048);

ALTER TABLE links ADD COLUMN ios_url        TEXT CHECK (ios_url IS NULL OR length(ios_url) <= 2048);
ALTER TABLE links ADD COLUMN ios_origin     TEXT;
ALTER TABLE links ADD COLUMN android_url    TEXT CHECK (android_url IS NULL OR length(android_url) <= 2048);
ALTER TABLE links ADD COLUMN android_origin TEXT;

-- For rewrite-origin, as links_app_origin_id is for url.
CREATE INDEX links_app_ios_origin     ON links (app_id, ios_origin, id)     WHERE ios_origin IS NOT NULL;
CREATE INDEX links_app_android_origin ON links (app_id, android_origin, id) WHERE android_origin IS NOT NULL;

-- The links a rewrite-origin has just moved, which carry its marker until its batch ends. Empty
-- otherwise. Without it, each rewrite would read every link already on the new origin.
CREATE INDEX links_rewrite_marker ON links (updated_by) WHERE substr(updated_by, 1, 8) = 'rewrite:';

-- One permanent generated link per set of destinations, not per url alone. A NULL never equals
-- another in a unique index, hence COALESCE. The new index is there before the old one goes.
CREATE UNIQUE INDEX links_app_urls_permanent
  ON links (app_id, url, COALESCE(ios_url, ''), COALESCE(android_url, '')) WHERE kind = 'generated' AND expires_at IS NULL;
DROP INDEX links_app_url_permanent;
