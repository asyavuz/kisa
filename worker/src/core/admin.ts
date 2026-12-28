// Administrators, apps and keys. See docs/spec.md §6 and §8.

import { newAdminId } from "../lib/encoding";
import { generateKey } from "../lib/keys";
import { APP_ID_RE, PREFIX_RE, RESERVED } from "../lib/paths";
import { ApiError } from "../lib/problem";
import { withoutControls } from "../lib/text";
import { formatAllowEntry, parseAllowEntry } from "../lib/urls";
import { AUDIT_INSERT } from "./audit";
import type { Db } from "./db";
import { guardFailure } from "./links";
import { allOf, appExists, guard, type Actor, type AppRow, type Fragment } from "./types";

export type Role = "owner" | "admin";

export interface AdminRow {
  id: string;
  name: string;
  role: Role;
  created_at: number;
  created_by: string | null;
  disabled_at: number | null;
}

export interface Session {
  admin: AdminRow;
  email: string;
  actor: Actor & { type: "admin" };
}

const LAST_SEEN_EVERY = 5 * 60_000;

/** Looks up the administrator for a verified Access identity, bootstrapping if allowed. */
export async function signIn(
  db: Db,
  email: string,
  idpId: string,
  bootstrapEmails: string[],
  now: number,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Session | null> {
  const find = () =>
    db.first<AdminRow & { last_seen_at: number | null; last_idp_id: string | null }>(
      `SELECT a.*, i.last_seen_at, i.last_idp_id FROM admin_identities i JOIN admins a ON a.id = i.admin_id WHERE i.email = ?`,
      email,
    );
  let row = await find();
  if (!row && bootstrapEmails.includes(email)) {
    await bootstrap(db, bootstrapEmails, now);
    row = await find();
  }
  if (row?.disabled_at !== null) return null;
  if (row.last_seen_at === null || now - row.last_seen_at > LAST_SEEN_EVERY || row.last_idp_id !== idpId) {
    waitUntil(
      db.d1.prepare("UPDATE admin_identities SET last_seen_at = ?, last_idp_id = ? WHERE email = ?").bind(now, idpId, email).run().catch(() => undefined),
    );
  }
  const admin: AdminRow = { id: row.id, name: row.name, role: row.role, created_at: row.created_at, created_by: row.created_by, disabled_at: row.disabled_at };
  return { admin, email, actor: { type: "admin", adminId: row.id, email } };
}

/**
 * One time only: while the admins table is empty, creates one owner per
 * listed email, each with that identity, in one guarded batch.
 */
/** The people of a bootstrap, from one bound JSON array of {id, email}. */
const PEOPLE = "SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.email') AS email FROM json_each(?)";

async function bootstrap(db: Db, emails: string[], now: number): Promise<void> {
  // Once per address: a repeated one would make a second owner whose identity insert is skipped.
  const people = JSON.stringify([...new Set(emails)].map((email) => ({ id: newAdminId(), email })));
  await db.batch([
    db.stmt(
      `INSERT INTO admins (id, name, role, created_at, created_by)
       SELECT p.id, p.email, 'owner', ?, NULL FROM (${PEOPLE}) p WHERE NOT EXISTS (SELECT 1 FROM admins)`,
      now, people,
    ),
    db.stmt(
      `INSERT INTO admin_identities (email, admin_id, added_at, added_by)
       SELECT p.email, p.id, ?, NULL FROM (${PEOPLE}) p
        WHERE EXISTS (SELECT 1 FROM admins WHERE id = p.id AND created_at = ?)
       ON CONFLICT DO NOTHING`,
      now, people, now,
    ),
    db.stmt(
      `${AUDIT_INSERT}
       SELECT ?, 'admin:' || p.id, p.email, 'admin.bootstrap', p.id, NULL FROM (${PEOPLE}) p
        WHERE EXISTS (SELECT 1 FROM admins WHERE id = p.id AND created_at = ?)`,
      now, people, now,
    ),
  ]);
}

/**
 * An audit row written only if `when` holds. Placed after its change, `when`
 * describes the row as changed; placed before it, the row as this request read
 * it, which the change then requires too. The second is exact: a request that
 * lost a race is never credited, even when the winner made the same change.
 */
export function auditIf(db: Db, s: Session, action: string, target: string | null, detail: unknown, now: number, when: Fragment): D1PreparedStatement {
  return db.stmt(
    `${AUDIT_INSERT} SELECT ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
    now, `admin:${s.admin.id}`, s.email, action, target, detail === null ? null : JSON.stringify(detail), ...when.params,
  );
}

/**
 * After a guarded write that did not apply: 401 if the administrator was
 * disabled or removed meanwhile, otherwise 409, someone else's change won.
 */
/** Throws 401 if the session's administrator is disabled now, 403 if no longer an owner. */
async function requireStillOwner(db: Db, s: Session): Promise<void> {
  const actor = await db.first<AdminRow>("SELECT * FROM admins WHERE id = ?", s.admin.id);
  if (actor?.disabled_at !== null) throw new ApiError("unauthorized");
  if (actor.role !== "owner") throw new ApiError("forbidden", "Only owners can manage administrators");
}

async function writeRefused(db: Db, s: Session): Promise<never> {
  const active = await db.first<{ id: string }>("SELECT id FROM admins WHERE id = ? AND disabled_at IS NULL", s.admin.id);
  throw active ? new ApiError("edit_conflict", "Someone else changed this at the same time: reload and try again") : new ApiError("unauthorized");
}

/** A new app, recognised by its ID and prefix together (the prefix is unique): id, prefix, created_at, created_by. */
const NEW_APP = "EXISTS (SELECT 1 FROM apps WHERE id = ? AND prefix = ? AND created_at = ? AND created_by = ?)";

// --- Apps -----------------------------------------------------------------

export async function createApp(db: Db, s: Session, input: { id: string; name: string; prefix: string; analytics: boolean }, now: number): Promise<AppRow> {
  if (!APP_ID_RE.test(input.id)) throw new ApiError("invalid_request", "The app ID must be 1 to 32 characters from a-z, 0-9 and -, starting with a letter or digit");
  if (!PREFIX_RE.test(input.prefix)) throw new ApiError("invalid_request", "The prefix must be 1 to 4 characters from a-z and 0-9");
  if ((RESERVED as readonly string[]).includes(input.prefix)) throw new ApiError("invalid_request", "That prefix is reserved");
  const name = withoutControls(input.name).trim();
  if (name.length < 1 || name.length > 80) throw new ApiError("invalid_request", "The name must be 1 to 80 characters");
  const taken = await db.first<{ id: string }>(
    "SELECT id FROM apps WHERE id = ? UNION ALL SELECT path FROM paths WHERE path = ?",
    input.id, input.prefix,
  );
  if (taken) throw new ApiError("slug_taken", "That app ID or prefix is already in use, or was a deleted app's");
  const g = guard(s.actor);
  const results = await db.batch([
    db.stmt(
      `INSERT INTO apps (id, name, prefix, analytics, created_at, created_by)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${g.sql} AND NOT EXISTS (SELECT 1 FROM paths WHERE path = ?)
       ON CONFLICT DO NOTHING`,
      input.id, name, input.prefix, input.analytics ? 1 : 0, now, s.admin.id, ...g.params, input.prefix,
    ),
    // Straight after the insert, changes() says whether this request made the app: a second create
    // by the same administrator in the same millisecond finds the first one's row, but made nothing.
    db.stmt(
      `${AUDIT_INSERT} SELECT ?, ?, ?, 'app.create', ?, ? WHERE changes() = 1`,
      now, `admin:${s.admin.id}`, s.email, input.id, JSON.stringify({ name, prefix: input.prefix, analytics: input.analytics }),
    ),
    db.stmt("SELECT changes() AS created"),
    // The insert above required the prefix free, in this same transaction.
    db.stmt(
      `INSERT INTO paths (path, kind, app_id) SELECT ?, 'prefix', ? WHERE ${NEW_APP} ON CONFLICT DO NOTHING`,
      input.prefix, input.id, input.id, input.prefix, now, s.admin.id,
    ),
    db.stmt("SELECT * FROM apps WHERE id = ?", input.id),
  ]);
  const created = (results[2]?.results[0] as { created: number } | undefined)?.created === 1;
  const app = results[4]?.results[0] as AppRow | undefined;
  if (created && app) return app;
  const active = await db.first<{ id: string }>("SELECT id FROM admins WHERE id = ? AND disabled_at IS NULL", s.admin.id);
  throw active ? new ApiError("slug_taken", "That app ID or prefix is already in use, or was a deleted app's") : new ApiError("unauthorized");
}

type AppChanges = { name?: string; analytics?: boolean; suspended?: boolean };

/** An app after the changes, and the audit actions they make. */
function nextApp(app: AppRow, changes: AppChanges, now: number): { name: string; analytics: number; suspendedAt: number | null; actions: string[] } {
  const name = changes.name === undefined ? app.name : withoutControls(changes.name).trim();
  if (name.length < 1 || name.length > 80) throw new ApiError("invalid_request", "The name must be 1 to 80 characters");
  let analytics = app.analytics;
  if (changes.analytics !== undefined) analytics = changes.analytics ? 1 : 0;
  let suspendedAt = app.suspended_at;
  if (changes.suspended === false) suspendedAt = null;
  if (changes.suspended === true) suspendedAt = app.suspended_at ?? now;
  const actions: string[] = [];
  if (name !== app.name) actions.push("app.rename");
  if (analytics !== app.analytics) actions.push(analytics ? "app.analytics_on" : "app.analytics_off");
  if (suspendedAt !== app.suspended_at) actions.push(suspendedAt ? "app.suspend" : "app.unsuspend");
  return { name, analytics, suspendedAt, actions };
}

export async function updateApp(db: Db, s: Session, id: string, changes: AppChanges, now: number): Promise<void> {
  const app = await db.first<AppRow>("SELECT * FROM apps WHERE id = ? AND deleted_at IS NULL", id);
  if (!app) throw new ApiError("not_found");
  const { name, analytics, suspendedAt, actions } = nextApp(app, changes, now);
  const g = guard(s.actor);
  if (actions.length === 0) return;
  // The update writes every column, so it requires the row as this request read it: otherwise it
  // would undo a change made meanwhile, such as a suspension.
  const before = allOf({ sql: "EXISTS (SELECT 1 FROM apps WHERE id = ? AND name = ? AND analytics = ? AND suspended_at IS ?)", params: [id, app.name, app.analytics, app.suspended_at] }, appExists(id), g);
  const done = allOf({ sql: "EXISTS (SELECT 1 FROM apps WHERE id = ? AND name = ? AND analytics = ? AND suspended_at IS ?)", params: [id, name, analytics, suspendedAt] }, appExists(id), g);
  const outcome = await db.batchThenFirst<{ done: number }>([
    ...actions.map((a) => auditIf(db, s, a, id, a === "app.rename" ? { from: app.name, to: name } : null, now, before)),
    db.stmt(`UPDATE apps SET name = ?, analytics = ?, suspended_at = ? WHERE id = ? AND ${before.sql}`, name, analytics, suspendedAt, id, ...before.params),
    db.stmt(`SELECT ${done.sql} AS done`, ...done.params),
  ]);
  if (outcome?.done !== 1) await writeRefused(db, s);
}

/**
 * Deletes an app for good, in one batch: its links, mobile apps and icon go, its keys are revoked
 * and its paths retired. The rows of the app and its paths stay, so that a printed short link can
 * never come to point at another app, nor a new app get this one's visits.
 */
export async function deleteApp(db: Db, s: Session, id: string, now: number): Promise<void> {
  // Every statement has the same condition, which holds until the last one marks the app deleted.
  const live = allOf(appExists(id), guard(s.actor));
  const outcome = await db.batchThenFirst<{ done: number }>([
    // Counted here, in the transaction, so that the audit log says exactly what went.
    db.stmt(
      `${AUDIT_INSERT} SELECT ?, ?, ?, 'app.delete', a.id, json_object('name', a.name, 'prefix', a.prefix,
              'links', (SELECT COUNT(*) FROM links WHERE app_id = a.id),
              'keys', (SELECT COUNT(*) FROM api_keys WHERE app_id = a.id AND revoked_at IS NULL),
              'mobile_apps', (SELECT COUNT(*) FROM mobile_apps WHERE app_id = a.id))
         FROM apps a WHERE a.id = ? AND ${live.sql}`,
      now, `admin:${s.admin.id}`, s.email, id, ...live.params,
    ),
    db.stmt(`UPDATE api_keys SET revoked_at = ? WHERE app_id = ? AND revoked_at IS NULL AND ${live.sql}`, now, id, ...live.params),
    db.stmt(
      `UPDATE paths SET retired_at = ? WHERE path IN (SELECT path FROM links WHERE app_id = ? UNION ALL SELECT prefix FROM apps WHERE id = ?)
          AND retired_at IS NULL AND ${live.sql}`,
      now, id, id, ...live.params,
    ),
    db.stmt(`DELETE FROM links WHERE app_id = ? AND ${live.sql}`, id, ...live.params),
    db.stmt(`DELETE FROM mobile_apps WHERE app_id = ? AND ${live.sql}`, id, ...live.params),
    db.stmt(`DELETE FROM app_icons WHERE app_id = ? AND ${live.sql}`, id, ...live.params),
    db.stmt(`UPDATE apps SET deleted_at = ? WHERE id = ? AND ${live.sql}`, now, id, ...live.params),
    db.stmt("SELECT changes() AS done"),
  ]);
  if (outcome?.done !== 1) throw new ApiError((await guardFailure(db, s.actor)) ?? "not_found");
}

// --- Keys -----------------------------------------------------------------

export function parseHosts(raw: unknown, ownHosts: Set<string>): string[] {
  let list: unknown[];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string") list = raw.split(/[\s,]+/);
  else throw new ApiError("invalid_request", "allowed_hosts must be a list of hosts");
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string" || item.trim() === "") continue;
    const entry = parseAllowEntry(item, ownHosts);
    if (!entry) throw new ApiError("invalid_request", `Not an acceptable host: ${item.slice(0, 80)}`);
    const f = formatAllowEntry(entry);
    if (!out.includes(f)) out.push(f);
  }
  if (out.length === 0) throw new ApiError("invalid_request", "A key needs at least one allowed host");
  if (out.length > 50) throw new ApiError("invalid_request", "A key can have at most 50 allowed hosts");
  return out;
}

/** A key's label as stored: without control or direction characters, trimmed, at most 80 characters, or null. */
function cleanKeyLabel(label: string | null): string | null {
  return label === null ? null : withoutControls(label).trim().slice(0, 80) || null;
}

/** A new key for an app. */
export async function createKey(db: Db, s: Session, appId: string, label: string | null, hosts: string[], now: number): Promise<{ id: string; key: string }> {
  const app = await db.first<AppRow>("SELECT * FROM apps WHERE id = ? AND deleted_at IS NULL", appId);
  if (!app) throw new ApiError("not_found");
  const cleanLabel = cleanKeyLabel(label);
  const k = await generateKey();
  const g = allOf(guard(s.actor), appExists(appId));
  await db.batch([
    db.stmt(
      `INSERT INTO api_keys (id, app_id, label, key_hash, allowed_hosts, created_at, created_by) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${g.sql}`,
      k.id, appId, cleanLabel, k.hash, JSON.stringify(hosts), now, s.admin.id, ...g.params,
    ),
    db.stmt(
      `${AUDIT_INSERT} SELECT ?, ?, ?, 'key.create', ?, ? WHERE EXISTS (SELECT 1 FROM api_keys WHERE id = ?)`,
      now, `admin:${s.admin.id}`, s.email, k.id, JSON.stringify({ app_id: appId, label: cleanLabel, allowed_hosts: hosts }), k.id,
    ),
  ]);
  const ok = await db.first<{ id: string }>("SELECT id FROM api_keys WHERE id = ?", k.id);
  if (!ok) throw new ApiError((await guardFailure(db, s.actor, appId)) ?? "unauthorized");
  return { id: k.id, key: k.key };
}

interface KeyRow {
  id: string;
  app_id: string;
  label: string | null;
  allowed_hosts: string;
  revoked_at: number | null;
}

async function loadKey(db: Db, id: string): Promise<KeyRow> {
  const row = /^[a-z2-7]{12}$/.test(id) ? await db.first<KeyRow>("SELECT id, app_id, label, allowed_hosts, revoked_at FROM api_keys WHERE id = ?", id) : null;
  if (!row) throw new ApiError("not_found");
  return row;
}

/**
 * Replaces a key: a new one with the same app, label and hosts, and the old one revoked, in one
 * batch. Both happen or neither does, so a rotation never leaves two keys working, or none.
 */
export async function rotateKey(db: Db, s: Session, id: string, now: number): Promise<{ id: string; key: string }> {
  const old = await loadKey(db, id);
  if (old.revoked_at !== null) throw new ApiError("edit_conflict", "This key is already revoked: create a new one instead");
  const k = await generateKey();
  const g = guard(s.actor);
  // The old key as this request read it: rotated or revoked meanwhile, it isn't replaced again, and
  // hosts narrowed meanwhile don't come back with the new key.
  const live = allOf(
    { sql: "EXISTS (SELECT 1 FROM api_keys WHERE id = ? AND revoked_at IS NULL AND label IS ? AND allowed_hosts = ?)", params: [id, old.label, old.allowed_hosts] },
    g,
  );
  const outcome = await db.batchThenFirst<{ done: number }>([
    auditIf(db, s, "key.create", k.id, { app_id: old.app_id, label: old.label, allowed_hosts: JSON.parse(old.allowed_hosts) as unknown }, now, live),
    auditIf(db, s, "key.rotate", k.id, { replaces: id }, now, live),
    auditIf(db, s, "key.revoke", id, { app_id: old.app_id }, now, live),
    db.stmt(
      `INSERT INTO api_keys (id, app_id, label, key_hash, allowed_hosts, created_at, created_by) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${live.sql}`,
      k.id, old.app_id, old.label, k.hash, old.allowed_hosts, now, s.admin.id, ...live.params,
    ),
    db.stmt("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM api_keys WHERE id = ?)", now, id, k.id),
    db.stmt("SELECT EXISTS (SELECT 1 FROM api_keys WHERE id = ?) AS done", k.id),
  ]);
  if (outcome?.done !== 1) await writeRefused(db, s);
  return { id: k.id, key: k.key };
}

export async function revokeKey(db: Db, s: Session, id: string, now: number): Promise<void> {
  const key = await loadKey(db, id);
  if (key.revoked_at !== null) return;
  const g = guard(s.actor);
  const live = allOf({ sql: "EXISTS (SELECT 1 FROM api_keys WHERE id = ? AND revoked_at IS NULL)", params: [id] }, g);
  const outcome = await db.batchThenFirst<{ revoked_at: number | null }>([
    auditIf(db, s, "key.revoke", id, { app_id: key.app_id }, now, live),
    db.stmt(`UPDATE api_keys SET revoked_at = ? WHERE id = ? AND ${live.sql}`, now, id, ...live.params),
    db.stmt("SELECT revoked_at FROM api_keys WHERE id = ?", id),
  ]);
  // Revoked by this request, or meanwhile by someone else: either way the key no longer works.
  if (outcome?.revoked_at == null) await writeRefused(db, s);
}

export async function updateKey(db: Db, s: Session, id: string, changes: { label?: string | null; hosts?: string[] }, now: number): Promise<void> {
  const key = await loadKey(db, id);
  const label = changes.label === undefined ? key.label : cleanKeyLabel(changes.label);
  const hosts = changes.hosts === undefined ? key.allowed_hosts : JSON.stringify(changes.hosts);
  // Nothing to change, nothing to log: as for apps and links.
  if (label === key.label && hosts === key.allowed_hosts) return;
  const g = guard(s.actor);
  // As for apps: the update writes both columns, so it requires them as this request read them.
  const before = allOf({ sql: "EXISTS (SELECT 1 FROM api_keys WHERE id = ? AND label IS ? AND allowed_hosts = ?)", params: [id, key.label, key.allowed_hosts] }, g);
  const done = allOf({ sql: "EXISTS (SELECT 1 FROM api_keys WHERE id = ? AND label IS ? AND allowed_hosts = ?)", params: [id, label, hosts] }, g);
  const detail = { label, allowed_hosts: JSON.parse(hosts) as unknown, before: { label: key.label, allowed_hosts: JSON.parse(key.allowed_hosts) as unknown } };
  const outcome = await db.batchThenFirst<{ done: number }>([
    auditIf(db, s, "key.update", id, detail, now, before),
    db.stmt(`UPDATE api_keys SET label = ?, allowed_hosts = ? WHERE id = ? AND ${before.sql}`, label, hosts, id, ...before.params),
    db.stmt(`SELECT ${done.sql} AS done`, ...done.params),
  ]);
  if (outcome?.done !== 1) await writeRefused(db, s);
}

// --- Administrators -------------------------------------------------------

function requireOwner(s: Session): void {
  if (s.admin.role !== "owner") throw new ApiError("forbidden", "Only owners can manage administrators");
}

function cleanEmail(raw: unknown): string {
  const e = typeof raw === "string" ? raw.trim() : "";
  // Printable ASCII with exactly one @: a class without @ on each side can't backtrack.
  if (!/^[\x21-\x3f\x41-\x7e]+@[\x21-\x3f\x41-\x7e]+$/.test(e) || e.length > 254) throw new ApiError("invalid_request", "Emails must be ASCII addresses");
  return e.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** SQL: true if, after the change, some active owner still has an identity other than `?` (the email being removed or moved). */
const OWNER_REMAINS = `EXISTS (SELECT 1 FROM admins o WHERE o.role = 'owner' AND o.disabled_at IS NULL
  AND EXISTS (SELECT 1 FROM admin_identities i WHERE i.admin_id = o.id AND i.email <> ?))`;

/** SQL: true if some active owner other than admin `?` has an identity. */
const OTHER_OWNER = `EXISTS (SELECT 1 FROM admins o WHERE o.role = 'owner' AND o.disabled_at IS NULL AND o.id <> ?
  AND EXISTS (SELECT 1 FROM admin_identities i WHERE i.admin_id = o.id))`;

/**
 * SQL: true if admin `?` is an active owner who still holds `?`, the email they signed in with. An
 * owner whose identity another owner removed or moved meanwhile can't finish a change: two owners
 * removing each other's emails at once can't both succeed and leave nobody who can sign in.
 */
const ACTOR_IS_OWNER = `EXISTS (SELECT 1 FROM admins a JOIN admin_identities ai ON ai.admin_id = a.id
  WHERE a.id = ? AND ai.email = ? AND a.role = 'owner' AND a.disabled_at IS NULL)`;

export async function addAdmin(db: Db, s: Session, input: { name: string; role: Role; emails: string[] }, now: number): Promise<string> {
  requireOwner(s);
  const name = withoutControls(input.name).trim();
  if (name.length < 1 || name.length > 80) throw new ApiError("invalid_request", "The name must be 1 to 80 characters");
  if (input.role !== "owner" && input.role !== "admin") throw new ApiError("invalid_request", "The role must be owner or admin");
  const emails = [...new Set(input.emails.map(cleanEmail))];
  if (emails.length === 0) throw new ApiError("invalid_request", "Add at least one email");
  const taken = await db.all<{ email: string }>("SELECT email FROM admin_identities WHERE email IN (SELECT value FROM json_each(?))", JSON.stringify(emails));
  const first = taken[0];
  if (first) throw new ApiError("slug_taken", `${first.email} already belongs to an administrator`);
  const id = newAdminId();
  const list = JSON.stringify(emails);
  // The administrator is created only while none of its emails belongs to anyone: one given to
  // someone else meanwhile would leave it without that identity.
  const outcome = await db.batchThenFirst<{ created: number; owner: number }>([
    db.stmt(
      `INSERT INTO admins (id, name, role, created_at, created_by) SELECT ?, ?, ?, ?, ?
        WHERE ${ACTOR_IS_OWNER} AND NOT EXISTS (SELECT 1 FROM admin_identities WHERE email IN (SELECT value FROM json_each(?)))`,
      id, name, input.role, now, s.admin.id, s.admin.id, s.email, list,
    ),
    ...emails.map((e) =>
      db.stmt(`INSERT INTO admin_identities (email, admin_id, added_at, added_by) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM admins WHERE id = ?) ON CONFLICT DO NOTHING`, e, id, now, s.admin.id, id),
    ),
    db.stmt(`${AUDIT_INSERT} SELECT ?, ?, ?, 'admin.add', ?, ? WHERE EXISTS (SELECT 1 FROM admins WHERE id = ?)`, now, `admin:${s.admin.id}`, s.email, id, JSON.stringify({ name, role: input.role, emails }), id),
    db.stmt(`SELECT EXISTS (SELECT 1 FROM admins WHERE id = ?) AS created, ${ACTOR_IS_OWNER} AS owner`, id, s.admin.id, s.email),
  ]);
  if (outcome?.created === 1) return id;
  if (outcome?.owner === 1) throw new ApiError("slug_taken", "One of the emails was just given to another administrator");
  throw new ApiError("forbidden", "Only owners can manage administrators");
}

/**
 * One change to an administrator: its UPDATE, which requires the column as
 * read; `before`, the same requirement for its audit row, written first; and
 * `done`, which holds once the change is in place, by this request or another.
 */
interface AdminStep {
  stmt: D1PreparedStatement;
  action: string;
  detail: unknown;
  before: Fragment;
  done: Fragment;
}

function renameStep(db: Db, s: Session, target: AdminRow, raw: string | undefined): AdminStep | null {
  const name = raw === undefined ? undefined : withoutControls(raw).trim();
  if (name === undefined || name === target.name) return null;
  if (name.length < 1 || name.length > 80) throw new ApiError("invalid_request", "The name must be 1 to 80 characters");
  return {
    stmt: db.stmt(`UPDATE admins SET name = ? WHERE id = ? AND name = ? AND ${ACTOR_IS_OWNER}`, name, target.id, target.name, s.admin.id, s.email),
    action: "admin.rename",
    detail: { from: target.name, to: name },
    before: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND name = ?)", params: [target.id, target.name] },
    done: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND name = ?)", params: [target.id, name] },
  };
}

function roleStep(db: Db, s: Session, target: AdminRow, role: Role | undefined): AdminStep | null {
  if (role === undefined || role === target.role) return null;
  if (target.id === s.admin.id) throw new ApiError("forbidden", "You can't change your own role");
  if (role !== "owner" && role !== "admin") throw new ApiError("invalid_request", "The role must be owner or admin");
  return {
    stmt: db.stmt(`UPDATE admins SET role = ? WHERE id = ? AND role = ? AND ${ACTOR_IS_OWNER} AND (? = 'owner' OR ${OTHER_OWNER})`, role, target.id, target.role, s.admin.id, s.email, role, target.id),
    action: "admin.role",
    detail: { from: target.role, to: role },
    before: { sql: `EXISTS (SELECT 1 FROM admins WHERE id = ? AND role = ?) AND (? = 'owner' OR ${OTHER_OWNER})`, params: [target.id, target.role, role, target.id] },
    done: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND role = ?)", params: [target.id, role] },
  };
}

function disableStep(db: Db, s: Session, target: AdminRow, disabled: boolean | undefined, now: number): AdminStep | null {
  if (disabled === undefined || disabled === (target.disabled_at !== null)) return null;
  if (target.id === s.admin.id) throw new ApiError("forbidden", "You can't disable yourself");
  if (!disabled) {
    return {
      stmt: db.stmt(`UPDATE admins SET disabled_at = NULL WHERE id = ? AND disabled_at IS NOT NULL AND ${ACTOR_IS_OWNER}`, target.id, s.admin.id, s.email),
      action: "admin.enable",
      detail: null,
      before: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND disabled_at IS NOT NULL)", params: [target.id] },
      done: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND disabled_at IS NULL)", params: [target.id] },
    };
  }
  return {
    stmt: db.stmt(`UPDATE admins SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL AND ${ACTOR_IS_OWNER} AND (role <> 'owner' OR ${OTHER_OWNER})`, now, target.id, s.admin.id, s.email, target.id),
    action: "admin.disable",
    detail: null,
    before: { sql: `EXISTS (SELECT 1 FROM admins WHERE id = ? AND disabled_at IS NULL AND (role <> 'owner' OR ${OTHER_OWNER}))`, params: [target.id, target.id] },
    done: { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ? AND disabled_at IS NOT NULL)", params: [target.id] },
  };
}

export async function updateAdmin(db: Db, s: Session, id: string, changes: { name?: string; role?: Role; disabled?: boolean }, now: number): Promise<void> {
  requireOwner(s);
  const target = await db.first<AdminRow>("SELECT * FROM admins WHERE id = ?", id);
  if (!target) throw new ApiError("not_found");
  const steps = [
    renameStep(db, s, target, changes.name),
    roleStep(db, s, target, changes.role),
    disableStep(db, s, target, changes.disabled, now),
  ].filter((step) => step !== null);
  if (steps.length === 0) return;
  // Each audit row is written first, on the same condition as its change: the column as this
  // request read it, and the actor still an active owner. A request that lost a race is not credited.
  const owner: Fragment = { sql: ACTOR_IS_OWNER, params: [s.admin.id, s.email] };
  const all = allOf(...steps.map((step) => step.done), owner);
  const outcome = await db.batchThenFirst<{ done: number }>([
    ...steps.map((step) => auditIf(db, s, step.action, id, step.detail, now, allOf(step.before, owner))),
    ...steps.map((step) => step.stmt),
    db.stmt(`SELECT ${all.sql} AS done`, ...all.params),
  ]);
  if (outcome?.done === 1) return;
  await requireStillOwner(db, s);
  // Someone else changed the administrator meanwhile, or this change would leave no owner.
  const latest = await db.first<AdminRow>("SELECT * FROM admins WHERE id = ?", id);
  if (latest && (latest.name !== target.name || latest.role !== target.role || (latest.disabled_at === null) !== (target.disabled_at === null))) {
    throw new ApiError("edit_conflict", "Someone else changed this at the same time: reload and try again");
  }
  throw new ApiError("forbidden", "That would leave no active owner who can sign in");
}

export async function addIdentity(db: Db, s: Session, adminId: string, rawEmail: unknown, now: number): Promise<void> {
  requireOwner(s);
  const email = cleanEmail(rawEmail);
  if (!(await db.first("SELECT id FROM admins WHERE id = ?", adminId))) throw new ApiError("not_found");
  const results = await db.batch([
    db.stmt(`INSERT INTO admin_identities (email, admin_id, added_at, added_by) SELECT ?, ?, ?, ? WHERE ${ACTOR_IS_OWNER} ON CONFLICT DO NOTHING`, email, adminId, now, s.admin.id, s.admin.id, s.email),
    // Straight after the insert, changes() says whether this request added the identity.
    db.stmt(`${AUDIT_INSERT} SELECT ?, ?, ?, 'identity.add', ?, ? WHERE changes() = 1`, now, `admin:${s.admin.id}`, s.email, adminId, JSON.stringify({ email })),
    // Read in the same transaction: whether it was added, and whose the email is now.
    db.stmt("SELECT changes() AS added, (SELECT admin_id FROM admin_identities WHERE email = ?) AS holder", email),
  ]);
  const out = results[2]?.results[0] as { added: number; holder: string | null } | undefined;
  if (out?.added === 1) return;
  // Nothing was added. An owner who was disabled or demoted meanwhile hears that first.
  await requireStillOwner(db, s);
  if (out?.holder !== adminId) throw new ApiError("slug_taken", "That email already belongs to another administrator; move it instead");
}

/**
 * After an identity change that did not apply: done anyway if the identity is
 * where it was going (`wanted`, null for removed), 404 if it has gone, 409 if
 * someone else moved it meanwhile, and otherwise refused by the owner rules.
 */
async function identityRefused(db: Db, s: Session, read: string, wanted: string | null, current: { admin_id: string } | null): Promise<void> {
  if ((current?.admin_id ?? null) === wanted) return;
  if (!current) throw new ApiError("not_found");
  if (current.admin_id !== read) throw new ApiError("edit_conflict", "Someone else changed this at the same time: reload and try again");
  const actor = await db.first<AdminRow>("SELECT * FROM admins WHERE id = ?", s.admin.id);
  if (actor?.disabled_at !== null) throw new ApiError("unauthorized");
  if (actor.role !== "owner") throw new ApiError("forbidden", "Only owners can manage administrators");
  // The email this request signed in with was removed or moved meanwhile.
  const holds = await db.first("SELECT 1 AS held FROM admin_identities WHERE email = ? AND admin_id = ?", s.email, s.admin.id);
  if (!holds) throw new ApiError("unauthorized");
  throw new ApiError("forbidden", "That would leave no active owner who can sign in");
}

export async function removeIdentity(db: Db, s: Session, rawEmail: unknown, now: number): Promise<void> {
  requireOwner(s);
  const email = cleanEmail(rawEmail);
  if (email === s.email) throw new ApiError("forbidden", "You can't remove the identity you're signed in with");
  const row = await db.first<{ admin_id: string }>("SELECT admin_id FROM admin_identities WHERE email = ?", email);
  if (!row) throw new ApiError("not_found");
  // The audit row and the delete share one condition, on the identity as this request read it.
  const removable: Fragment = {
    sql: `EXISTS (SELECT 1 FROM admin_identities WHERE email = ? AND admin_id = ?) AND ${ACTOR_IS_OWNER} AND ${OWNER_REMAINS}`,
    params: [email, row.admin_id, s.admin.id, s.email, email],
  };
  const after = await db.batchThenFirst<{ admin_id: string }>([
    auditIf(db, s, "identity.remove", row.admin_id, { email }, now, removable),
    db.stmt(`DELETE FROM admin_identities WHERE email = ? AND ${removable.sql}`, email, ...removable.params),
    db.stmt("SELECT admin_id FROM admin_identities WHERE email = ?", email),
  ]);
  // Gone, whether this request or another one removed it.
  if (after) await identityRefused(db, s, row.admin_id, null, after);
}

export async function moveIdentity(db: Db, s: Session, rawEmail: unknown, toAdminId: string, now: number): Promise<void> {
  requireOwner(s);
  const email = cleanEmail(rawEmail);
  // As for removing: the owner would go on signed in as someone else, without an identity.
  if (email === s.email) throw new ApiError("forbidden", "You can't move the identity you're signed in with");
  const row = await db.first<{ admin_id: string; name: string }>(
    "SELECT i.admin_id, a.name FROM admin_identities i JOIN admins a ON a.id = i.admin_id WHERE i.email = ?",
    email,
  );
  if (!row) throw new ApiError("not_found");
  const to = await db.first<AdminRow>("SELECT * FROM admins WHERE id = ?", toAdminId);
  if (!to) throw new ApiError("not_found");
  if (row.admin_id === toAdminId) return;
  // The move requires the identity where this request read it, so the audit row's "from" is true.
  const movable: Fragment = {
    sql: `EXISTS (SELECT 1 FROM admin_identities WHERE email = ? AND admin_id = ?) AND ${ACTOR_IS_OWNER}
      AND (${OWNER_REMAINS} OR EXISTS (SELECT 1 FROM admins WHERE id = ? AND role = 'owner' AND disabled_at IS NULL))`,
    params: [email, row.admin_id, s.admin.id, s.email, email, toAdminId],
  };
  const after = await db.batchThenFirst<{ admin_id: string }>([
    auditIf(db, s, "identity.move", toAdminId, { email, from: row.admin_id, from_name: row.name, to: toAdminId, to_name: to.name }, now, movable),
    db.stmt(`UPDATE admin_identities SET admin_id = ? WHERE email = ? AND ${movable.sql}`, toAdminId, email, ...movable.params),
    db.stmt("SELECT admin_id FROM admin_identities WHERE email = ?", email),
  ]);
  await identityRefused(db, s, row.admin_id, toAdminId, after);
}
