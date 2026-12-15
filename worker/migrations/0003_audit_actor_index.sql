-- Kısa 0.1.0: the audit log filtered by actor pages in ID order (WHERE actor = ? AND id < ?
-- ORDER BY id DESC). audit_log_actor (actor, at) put `at` before the row ID, so each page read and
-- sorted every row that actor ever wrote; this index reads at most a page.
CREATE INDEX audit_log_actor_id ON audit_log (actor, id);
DROP INDEX audit_log_actor;
