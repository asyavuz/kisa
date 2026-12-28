-- Kısa: deleting an app. Its links, mobile apps and icon go and its keys are revoked, but the row
-- stays, so that its ID and prefix are never given to another app. See docs/spec.md §2.
ALTER TABLE apps ADD COLUMN deleted_at INTEGER;
