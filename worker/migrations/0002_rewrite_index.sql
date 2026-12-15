-- Kısa 0.1.0: an index for rewrite-origin, which pages an app's links on one origin in ID order.
-- links_app_origin orders by created_at and stays for the list endpoint's origin filter; without
-- this index each rewrite call read and sorted every link on the origin.
CREATE INDEX links_app_origin_id ON links (app_id, origin, id);
