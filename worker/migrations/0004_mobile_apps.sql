-- Kısa: the iPhone and Android apps that open an app's short links, published in the association
-- files of the short host. See docs/decisions.md §2 ("Mobile apps").
CREATE TABLE mobile_apps (
  id           TEXT PRIMARY KEY,           -- 'mob_' + 12 random base32 characters
  app_id       TEXT NOT NULL REFERENCES apps(id),
  platform     TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  identifier   TEXT NOT NULL,              -- ios: 'TEAMID.bundle.id'; android: the package name
  fingerprints TEXT NOT NULL,              -- JSON array of SHA-256 fingerprints; '[]' for ios
  patterns     TEXT NOT NULL,              -- JSON array of slug patterns, at least one
  version      INTEGER NOT NULL DEFAULT 1, -- bumped on every change; used by conditional writes
  created_at   INTEGER NOT NULL,
  created_by   TEXT NOT NULL,              -- admin id
  updated_at   INTEGER NOT NULL,
  updated_by   TEXT NOT NULL,              -- admin id
  UNIQUE (platform, identifier)            -- Android reads one declaration of an app per site
);
CREATE INDEX mobile_apps_app ON mobile_apps (app_id, created_at, id);
