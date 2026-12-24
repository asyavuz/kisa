-- Kısa: an app's own icon, shown in the panel instead of its emblem. In a table of its own, so
-- that reading an app never reads the picture. See docs/decisions.md §8 ("Look").
CREATE TABLE app_icons (
  app_id     TEXT PRIMARY KEY REFERENCES apps(id),
  tag        TEXT NOT NULL,             -- the start of the picture's SHA-256, for its address
  png        BLOB NOT NULL CHECK (length(png) <= 98304),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL              -- admin id
);
