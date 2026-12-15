-- Kısa: initial schema. See docs/decisions.md, section 6.
-- All timestamps are milliseconds since the Unix epoch, in UTC.
-- D1 enforces foreign keys.

CREATE TABLE apps (                        -- never deleted; id and prefix never change
  id           TEXT PRIMARY KEY,           -- [a-z0-9-]{1,32}
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL UNIQUE,       -- [a-z0-9]{1,4}; also registered in paths
  analytics    INTEGER NOT NULL DEFAULT 0 CHECK (analytics IN (0, 1)),
  suspended_at INTEGER,
  created_at   INTEGER NOT NULL,
  created_by   TEXT NOT NULL               -- admin id
);

CREATE TABLE api_keys (                    -- never deleted; revoked instead
  id            TEXT PRIMARY KEY,
  app_id        TEXT NOT NULL REFERENCES apps(id),
  label         TEXT,
  key_hash      TEXT NOT NULL,
  allowed_hosts TEXT NOT NULL,             -- JSON array, at least one entry
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,             -- admin id
  revoked_at    INTEGER,
  last_used_at  INTEGER
);
CREATE INDEX api_keys_app     ON api_keys (app_id);
CREATE INDEX api_keys_creator ON api_keys (created_by);

CREATE TABLE paths (                       -- every name on the short host, live or retired
  path       TEXT PRIMARY KEY,             -- 'x7k2p9q', 'cv', 'k', 'k/a1b2'
  kind       TEXT NOT NULL CHECK (kind IN ('reserved', 'prefix', 'generated', 'root', 'chosen')),
  app_id     TEXT REFERENCES apps(id),     -- NULL only for reserved names
  retired_at INTEGER,
  UNIQUE (path, app_id, kind)              -- target of the composite foreign key below
);

CREATE TABLE links (                       -- a deleted link's row is removed; its path is retired
  id         TEXT PRIMARY KEY,             -- 'lnk_' + 12 random base32 characters
  path       TEXT NOT NULL UNIQUE,
  app_id     TEXT NOT NULL REFERENCES apps(id),
  kind       TEXT NOT NULL CHECK (kind IN ('generated', 'chosen', 'root')),
  sealed     INTEGER NOT NULL DEFAULT 0 CHECK (sealed IN (0, 1)),
  url        TEXT NOT NULL CHECK (length(url) <= 2048),
  origin     TEXT NOT NULL,                -- scheme://host[:port] of url
  expires_at INTEGER,
  note       TEXT CHECK (note IS NULL OR length(note) <= 500),
  version    INTEGER NOT NULL DEFAULT 1,   -- bumped on every change; used by conditional writes
  created_by TEXT NOT NULL,                -- 'key:<id>' or 'admin:<id>'
  updated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (path, app_id, kind) REFERENCES paths (path, app_id, kind)
);
CREATE INDEX links_app_created ON links (app_id, created_at, id);
CREATE INDEX links_app_origin  ON links (app_id, origin, created_at, id);
CREATE UNIQUE INDEX links_app_url_permanent
  ON links (app_id, url) WHERE kind = 'generated' AND expires_at IS NULL;

CREATE TABLE admins (
  id          TEXT PRIMARY KEY,            -- 'adm_' + 12 random base32 characters
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'admin')),
  created_at  INTEGER NOT NULL,
  created_by  TEXT,                        -- admin id; NULL for bootstrap owners
  disabled_at INTEGER
);

CREATE TABLE admin_identities (
  email        TEXT PRIMARY KEY,           -- ASCII lower case
  admin_id     TEXT NOT NULL REFERENCES admins(id),
  added_at     INTEGER NOT NULL,
  added_by     TEXT,                       -- admin id; NULL for bootstrap identities
  last_idp_id  TEXT,
  last_seen_at INTEGER
);
CREATE INDEX admin_identities_admin ON admin_identities (admin_id);

CREATE TABLE audit_log (                   -- append-only: no code path updates or deletes rows
  id       INTEGER PRIMARY KEY,
  at       INTEGER NOT NULL,
  actor    TEXT NOT NULL,                  -- 'admin:<id>', 'key:<id>' or 'recovery'
  identity TEXT,
  action   TEXT NOT NULL,
  target   TEXT,
  detail   TEXT                            -- JSON; never a key, a key hash, a secret, or a sealed path or URL
);
CREATE INDEX audit_log_at    ON audit_log (at);
CREATE INDEX audit_log_actor ON audit_log (actor, at);

INSERT INTO paths (path, kind, app_id) VALUES
  ('api', 'reserved', NULL),
  ('www', 'reserved', NULL),
  ('admin', 'reserved', NULL),
  ('robots', 'reserved', NULL);
