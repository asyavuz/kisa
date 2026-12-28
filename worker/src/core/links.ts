// Creating, changing, deleting and restoring links. See docs/spec.md §2,
// §4 and §6 ("Statement patterns").
//
// Every write is one db.batch(). A statement that matches no rows doesn't
// fail the batch, and a broken UNIQUE constraint aborts all of it without
// saying which statement failed. So every statement is guarded, each guard
// checks the outcome of the statement before it, inserts use ON CONFLICT DO
// NOTHING, and the result is read back afterwards to classify it.

import { randomFrom, SLUG_ALPHABET, newLinkId } from "../lib/encoding";
import type { ErrorCode } from "../lib/problem";
import { GENERATED_LENGTH } from "../lib/paths";
import { MAX_URL_LENGTH, type Destination } from "../lib/urls";
import { AUDIT_INSERT, linkDetail } from "./audit";
import { DbUnavailable, type Db } from "./db";
import { actorIdentity, actorTag, allOf, appExists, guard, type Actor, type Fragment, type LinkKind, type LinkRow } from "./types";

export const MIN_EXPIRY_MS = 60_000;
const GENERATE_ATTEMPTS = 5;
/**
 * The most queries one attempt at a generated slug makes: its batch, which
 * reads the result back itself, then after a miss the lookup for the same
 * link made meanwhile and the check of why the guarded write did nothing.
 * A create may make one lookup before its first attempt. A success needs
 * two, so a full batch of 20 fits the budget.
 */
const QUERIES_PER_ATTEMPT = 3;
const QUERIES_PER_CREATE = QUERIES_PER_ATTEMPT + 1;

export interface CreateInput {
  dest: Destination;
  /** The destinations for iPhone and Android visitors; null for the same as `dest`. */
  ios: Destination | null;
  android: Destination | null;
  kind: LinkKind;
  /** The registry path: 'k/a1b2' for chosen, 'cv' for root; null for generated. */
  path: string | null;
  expiresAt: number | null;
  note: string | null;
  sealed: boolean;
}

export type CreateOutcome =
  | { kind: "created"; row: LinkRow }
  | { kind: "existing"; row: LinkRow }
  | { kind: "conflict"; row: LinkRow | null }
  | { kind: "error"; code: ErrorCode; detail?: string };

export type ChangeOutcome =
  | { kind: "updated"; row: LinkRow }
  | { kind: "unchanged"; row: LinkRow }
  | { kind: "deleted" }
  | { kind: "error"; code: ErrorCode; detail?: string };

interface PathProbe {
  p_kind: string;
  p_app: string | null;
  p_retired: number | null;
}

/** Why a guarded write did nothing, if it was the guard, or `appId` given, that app being deleted. */
export async function guardFailure(db: Db, actor: Actor, appId: string | null = null): Promise<ErrorCode | null> {
  if (actor.type === "key") {
    const r = await db.first<{ revoked_at: number | null; suspended_at: number | null }>(
      "SELECT k.revoked_at, a.suspended_at FROM api_keys k JOIN apps a ON a.id = k.app_id WHERE k.id = ?",
      actor.keyId,
    );
    if (r?.revoked_at !== null) return "unauthorized";
    if (r.suspended_at !== null) return "app_suspended";
    return null;
  }
  const r = await db.first<{ disabled_at: number | null; holds: number; app_deleted: number }>(
    `SELECT disabled_at, EXISTS (SELECT 1 FROM admin_identities WHERE admin_id = admins.id AND email = ?) AS holds,
            EXISTS (SELECT 1 FROM apps WHERE id = ? AND deleted_at IS NOT NULL) AS app_deleted FROM admins WHERE id = ?`,
    actor.email,
    appId,
    actor.adminId,
  );
  if (r?.disabled_at !== null || r.holds !== 1) return "unauthorized";
  return r.app_deleted === 1 ? "not_found" : null;
}

/** A link's destinations, as its row holds them. */
type Urls = Pick<LinkRow, "url" | "origin" | "ios_url" | "ios_origin" | "android_url" | "android_origin">;

function urlsOf(input: Pick<CreateInput, "dest" | "ios" | "android">): Urls {
  return {
    url: input.dest.href,
    origin: input.dest.origin,
    ios_url: input.ios?.href ?? null,
    ios_origin: input.ios?.origin ?? null,
    android_url: input.android?.href ?? null,
    android_origin: input.android?.origin ?? null,
  };
}

function sameUrls(a: Urls, b: Urls): boolean {
  return a.url === b.url && a.ios_url === b.ios_url && a.android_url === b.android_url;
}

/** An app's permanent generated link to these destinations: links_app_urls_permanent allows one. */
function permanentTo(appId: string, urls: Pick<Urls, "url" | "ios_url" | "android_url">): Fragment {
  return {
    // Written as the index has them, so that D1 looks the one link up by all three.
    sql: "app_id = ? AND url = ? AND COALESCE(ios_url, '') = ? AND COALESCE(android_url, '') = ? AND kind = 'generated' AND expires_at IS NULL",
    params: [appId, urls.url, urls.ios_url ?? "", urls.android_url ?? ""],
  };
}

function sameLink(row: LinkRow, input: CreateInput): boolean {
  return sameUrls(row, urlsOf(input)) && row.expires_at === input.expiresAt && (row.sealed === 1) === input.sealed;
}

function isLive(row: LinkRow, now: number): boolean {
  return row.expires_at === null || row.expires_at > now;
}

/** Classifies an existing link against a create request. */
function classify(row: LinkRow, input: CreateInput, now: number): CreateOutcome {
  return isLive(row, now) && sameLink(row, input) ? { kind: "existing", row } : { kind: "conflict", row };
}

function linkInsert(db: Db, actor: Actor, appId: string, id: string, path: string, input: CreateInput, now: number): D1PreparedStatement {
  const g = allOf(guard(actor), appExists(appId));
  const tag = actorTag(actor);
  const u = urlsOf(input);
  return db.stmt(
    `INSERT INTO links (id, path, app_id, kind, sealed, url, origin, ios_url, ios_origin, android_url, android_origin, expires_at, note, version, created_by, updated_by, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?
     WHERE ${g.sql}
       AND EXISTS (SELECT 1 FROM paths WHERE path = ? AND app_id = ? AND kind = ? AND retired_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM links WHERE path = ?)
     ON CONFLICT DO NOTHING`,
    id, path, appId, input.kind, input.sealed ? 1 : 0, u.url, u.origin, u.ios_url, u.ios_origin, u.android_url, u.android_origin, input.expiresAt, input.note, tag, tag, now, now,
    ...g.params,
    path, appId, input.kind,
    path,
  );
}

/** An audit row written only if `when` holds after the statements before it. */
function auditInsert(db: Db, actor: Actor, action: string, target: string, detail: unknown, when: Fragment, now: number): D1PreparedStatement {
  return db.stmt(
    `${AUDIT_INSERT} SELECT ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
    now, actorTag(actor), actorIdentity(actor), action, target, JSON.stringify(detail),
    ...when.params,
  );
}

function linkExists(id: string): Fragment {
  return { sql: "EXISTS (SELECT 1 FROM links WHERE id = ?)", params: [id] };
}

/**
 * Creates a link. The caller has already validated the fields and checked
 * the destination against the key's allowed hosts.
 */
export async function createLink(db: Db, actor: Actor, appId: string, input: CreateInput, now: number): Promise<CreateOutcome> {
  if (db.remaining() < QUERIES_PER_CREATE) return { kind: "error", code: "unavailable", detail: "Not attempted: send it again" };
  return input.path === null ? createGenerated(db, actor, appId, input, now) : createNamed(db, actor, appId, input, input.path, now);
}

function tooSoon(input: CreateInput, now: number): CreateOutcome | null {
  return input.expiresAt !== null && input.expiresAt < now + MIN_EXPIRY_MS
    ? { kind: "error", code: "invalid_request", detail: "expires_at must be at least 60 seconds in the future" }
    : null;
}

const CONFLICT: CreateOutcome = { kind: "conflict", row: null };

/** What a path that already exists means for a create: its outcome, or null if the create may take it. */
function existingPath(probe: PathProbe & Partial<LinkRow>, appId: string, input: CreateInput, now: number): CreateOutcome | null {
  if (probe.p_kind !== input.kind) return CONFLICT;
  if (probe.id) {
    const row = probe as LinkRow;
    return row.app_id === appId ? classify(row, input, now) : CONFLICT;
  }
  // A retired or link-less path: chosen paths stay with their app; root paths can move.
  if (input.kind === "chosen" && probe.p_app !== appId) return CONFLICT;
  if (input.kind === "root" && probe.p_retired === null && probe.p_app !== appId) return CONFLICT;
  return null;
}

async function createNamed(db: Db, actor: Actor, appId: string, input: CreateInput, path: string, now: number): Promise<CreateOutcome> {
  const probe = await db.first<PathProbe & Partial<LinkRow>>(
    `SELECT p.kind AS p_kind, p.app_id AS p_app, p.retired_at AS p_retired, l.*
       FROM paths p LEFT JOIN links l ON l.path = p.path WHERE p.path = ?`,
    path,
  );
  const known = probe ? existingPath(probe, appId, input, now) : null;
  if (known) return known;

  const early = tooSoon(input, now);
  if (early) return early;

  const id = newLinkId();
  const g = allOf(guard(actor), appExists(appId));
  const detail = await linkDetail({ id, app_id: appId, kind: input.kind, sealed: input.sealed ? 1 : 0, path, ...urlsOf(input), expires_at: input.expiresAt, note: input.note });
  let row: LinkRow | null;
  try {
    row = await db.batchThenFirst<LinkRow>([
      db.stmt(
        `INSERT INTO paths (path, kind, app_id) SELECT ?, ?, ? WHERE ${g.sql}
         ON CONFLICT (path) DO UPDATE SET retired_at = NULL, app_id = excluded.app_id
         WHERE paths.kind = excluded.kind AND paths.retired_at IS NOT NULL
           AND (paths.kind = 'root' OR paths.app_id = excluded.app_id)`,
        path, input.kind, appId, ...g.params,
      ),
      linkInsert(db, actor, appId, id, path, input, now),
      auditInsert(db, actor, "link.create", id, detail, linkExists(id), now),
      db.stmt("SELECT * FROM links WHERE path = ?", path),
    ]);
  } catch (e) {
    row = await committedAnyway(db, id, e);
  }

  if (row?.id === id) return { kind: "created", row };
  if (row) return row.app_id === appId ? classify(row, input, now) : CONFLICT;
  const failed = await guardFailure(db, actor, appId);
  return failed ? { kind: "error", code: failed } : CONFLICT;
}

async function findPermanent(db: Db, appId: string, input: CreateInput): Promise<LinkRow | null> {
  const same = permanentTo(appId, urlsOf(input));
  return db.first<LinkRow>(`SELECT * FROM links WHERE ${same.sql}`, ...same.params);
}

/**
 * After a generated slug's insert did nothing: the permanent link that won a
 * race to the same URL, the guard's error, or null to try another slug.
 */
async function afterMiss(db: Db, actor: Actor, appId: string, input: CreateInput): Promise<CreateOutcome | null> {
  if (input.expiresAt === null) {
    const raced = await findPermanent(db, appId, input);
    if (raced) return { kind: "existing", row: raced };
  }
  const failed = await guardFailure(db, actor, appId);
  return failed ? { kind: "error", code: failed } : null;
}

/**
 * D1 can commit a batch and then fail to answer it. Before calling a create
 * failed, look for the link by its new ID: a generated link with an expiry
 * isn't found again by a retry, and for the others the answer is still more
 * useful than a 503. If the lookup fails too, the first error stands, and the
 * caller can't tell whether the link was made.
 */
async function committedAnyway(db: Db, id: string, error: unknown): Promise<LinkRow> {
  if (!(error instanceof DbUnavailable) || db.remaining() < 1) throw error;
  const row = await db.first<LinkRow>("SELECT * FROM links WHERE id = ?", id).catch(() => null);
  if (!row) throw error;
  return row;
}

async function createGenerated(db: Db, actor: Actor, appId: string, input: CreateInput, now: number): Promise<CreateOutcome> {
  const permanent = input.expiresAt === null;
  if (permanent) {
    const existing = await findPermanent(db, appId, input);
    if (existing) return { kind: "existing", row: existing };
  }
  const early = tooSoon(input, now);
  if (early) return early;

  const g = allOf(guard(actor), appExists(appId));
  for (let attempt = 0; attempt < GENERATE_ATTEMPTS; attempt++) {
    if (db.remaining() < QUERIES_PER_ATTEMPT) break;
    const path = randomFrom(SLUG_ALPHABET, GENERATED_LENGTH);
    const id = newLinkId();
    const detail = await linkDetail({ id, app_id: appId, kind: "generated", sealed: input.sealed ? 1 : 0, path, ...urlsOf(input), expires_at: input.expiresAt, note: input.note });
    let row: LinkRow | null;
    try {
      row = await db.batchThenFirst<LinkRow>([
        db.stmt(`INSERT INTO paths (path, kind, app_id) SELECT ?, 'generated', ? WHERE ${g.sql} ON CONFLICT (path) DO NOTHING`, path, appId, ...g.params),
        linkInsert(db, actor, appId, id, path, input, now),
        auditInsert(db, actor, "link.create", id, detail, linkExists(id), now),
        db.stmt("SELECT * FROM links WHERE id = ?", id),
      ]);
    } catch (e) {
      row = await committedAnyway(db, id, e);
    }
    if (row) return { kind: "created", row };
    const missed = await afterMiss(db, actor, appId, input);
    if (missed) return missed;
    // Otherwise the slug collided with an existing name: try another.
  }
  return { kind: "error", code: "unavailable", detail: "Could not allocate a slug; send it again" };
}

export interface LinkChanges {
  dest?: Destination;
  /** undefined: unchanged; null: clear, so that these visitors go to `url`. */
  ios?: Destination | null;
  android?: Destination | null;
  /** undefined: unchanged; null: clear. */
  expiresAt?: number | null;
  note?: string | null;
}

/** Applies a PATCH. The caller has checked ownership and allowed hosts. */
export async function updateLink(db: Db, actor: Actor, current: LinkRow, changes: LinkChanges, now: number): Promise<ChangeOutcome> {
  const next: LinkRow = {
    ...current,
    url: changes.dest?.href ?? current.url,
    origin: changes.dest?.origin ?? current.origin,
    ...(changes.ios === undefined ? {} : { ios_url: changes.ios?.href ?? null, ios_origin: changes.ios?.origin ?? null }),
    ...(changes.android === undefined ? {} : { android_url: changes.android?.href ?? null, android_origin: changes.android?.origin ?? null }),
    expires_at: changes.expiresAt === undefined ? current.expires_at : changes.expiresAt,
    note: changes.note === undefined ? current.note : changes.note,
  };
  if (sameUrls(next, current) && next.expires_at === current.expires_at && next.note === current.note) {
    return { kind: "unchanged", row: current };
  }
  // Only a new expiry must be in the future: resending the link's current one, with other changes, is fine.
  if (changes.expiresAt != null && changes.expiresAt !== current.expires_at && changes.expiresAt < now + MIN_EXPIRY_MS) {
    return { kind: "error", code: "invalid_request", detail: "expires_at must be at least 60 seconds in the future" };
  }
  const same = permanentTo(current.app_id, next);
  const urlTaken = async (): Promise<boolean> =>
    next.kind === "generated" &&
    next.expires_at === null &&
    (await db.first<{ id: string }>(`SELECT id FROM links WHERE ${same.sql} AND id <> ?`, ...same.params, current.id)) !== null;
  if (await urlTaken()) return { kind: "error", code: "url_taken" };

  const g = guard(actor);
  const detail = { before: await linkDetail(current), after: await linkDetail(next) };
  const results = await db.batch([
    db.stmt(
      `UPDATE OR IGNORE links SET url = ?, origin = ?, ios_url = ?, ios_origin = ?, android_url = ?, android_origin = ?, expires_at = ?, note = ?, version = version + 1, updated_at = ?, updated_by = ?
       WHERE id = ? AND version = ? AND ${g.sql}`,
      next.url, next.origin, next.ios_url, next.ios_origin, next.android_url, next.android_origin, next.expires_at, next.note, now, actorTag(actor), current.id, current.version, ...g.params,
    ),
    // Straight after the UPDATE, changes() says whether this request's own UPDATE applied: an
    // identical PATCH that won the race leaves the same row, but not the same count.
    auditInsert(db, actor, "link.update", current.id, detail, { sql: "changes() = 1", params: [] }, now),
    // And straight after the audit insert, whether that was written; then the row as this batch
    // left it, so that a later write can't make a committed change look lost.
    db.stmt("SELECT changes() AS applied"),
    db.stmt("SELECT * FROM links WHERE id = ?", current.id),
  ]);
  const applied = (results[2]?.results[0] as { applied: number } | undefined)?.applied === 1;
  const row = (results[3]?.results[0] as LinkRow | undefined) ?? null;
  if (applied && row) return { kind: "updated", row };

  // Nothing was written. The guard comes first: a revoked key gets 401 even if the link is gone.
  const failed = await guardFailure(db, actor);
  if (failed) return { kind: "error", code: failed };
  if (!row) return { kind: "error", code: "not_found" };
  if (row.version === current.version && (await urlTaken())) return { kind: "error", code: "url_taken" };
  return { kind: "error", code: "edit_conflict" };
}

/**
 * Deletes a link and retires its path. The caller has checked ownership and
 * allowed hosts. The batch first claims the row: only one request can move it
 * from `version` to `version + 1` with this time and its delete marker, and
 * only while the actor may write. The audit row, the retired path and the delete all follow
 * from that claim, so a request that lost a race (the link deleted or changed
 * by someone else, or the actor revoked) writes nothing and isn't credited.
 */
export async function deleteLink(db: Db, actor: Actor, current: LinkRow, now: number): Promise<ChangeOutcome> {
  const g = guard(actor);
  // The claim's updated_by is a marker that no other write uses, so a PATCH by the same key in the
  // same millisecond can't pass for this claim. The row is deleted in the same batch, so the
  // marker is never seen.
  const marker = `delete:${actorTag(actor)}`;
  const claim = [current.id, current.version + 1, now, marker];
  const claimed: Fragment = { sql: "EXISTS (SELECT 1 FROM links WHERE id = ? AND version = ? AND updated_at = ? AND updated_by = ?)", params: claim };
  const after = await db.batchThenFirst<{ deleted: number; live: number }>([
    db.stmt(
      `UPDATE links SET version = version + 1, updated_at = ?, updated_by = ? WHERE id = ? AND version = ? AND ${g.sql}`,
      now, marker, current.id, current.version, ...g.params,
    ),
    auditInsert(db, actor, "link.delete", current.id, await linkDetail(current), claimed, now),
    db.stmt(`UPDATE paths SET retired_at = ? WHERE path = ? AND retired_at IS NULL AND ${claimed.sql}`, now, current.path, ...claimed.params),
    db.stmt("DELETE FROM links WHERE id = ? AND version = ? AND updated_at = ? AND updated_by = ?", ...claim),
    // Straight after the DELETE, changes() counts the rows that this request's own DELETE removed.
    db.stmt("SELECT changes() AS deleted, EXISTS (SELECT 1 FROM links WHERE id = ?) AS live", current.id),
  ]);
  if (after?.deleted === 1) return { kind: "deleted" };
  const failed = await guardFailure(db, actor);
  if (failed) return { kind: "error", code: failed };
  return { kind: "error", code: after?.live === 1 ? "edit_conflict" : "not_found" };
}

export interface RewriteResult {
  updated: number;
  skipped: { id: string; reason: "url_taken" | "too_long" }[];
  next: string | null;
}

export const REWRITE_PAGE = 200;

/**
 * The links of an app with a destination on `origin`, between two IDs. A union of three ranges, each
 * read from its own index: an OR over the three columns could make D1 read every link of the app.
 * Root slugs are left out.
 */
function onOrigin(appId: string, origin: string, after: string, last: string): Fragment {
  const range = [appId, origin, after, last];
  return {
    sql: `SELECT id FROM links WHERE app_id = ? AND origin = ? AND kind <> 'root' AND id > ? AND id <= ?
          UNION SELECT id FROM links WHERE app_id = ? AND ios_origin = ? AND kind <> 'root' AND id > ? AND id <= ?
          UNION SELECT id FROM links WHERE app_id = ? AND android_origin = ? AND kind <> 'root' AND id > ? AND id <= ?`,
    params: [...range, ...range, ...range],
  };
}

/** The links that carry a rewrite's marker. The first term is the condition of the index links_rewrite_marker, which D1 uses only if it is written alike. */
const MARKED = "substr(updated_by, 1, 8) = 'rewrite:' AND updated_by = ?";

/** The first page of the same links after an ID, in ID order. */
const REWRITE_FIRST = `
  SELECT id FROM (SELECT id FROM links WHERE app_id = ? AND origin = ? AND kind <> 'root' AND id > ? ORDER BY id LIMIT ${REWRITE_PAGE})
  UNION SELECT id FROM (SELECT id FROM links WHERE app_id = ? AND ios_origin = ? AND kind <> 'root' AND id > ? ORDER BY id LIMIT ${REWRITE_PAGE})
  UNION SELECT id FROM (SELECT id FROM links WHERE app_id = ? AND android_origin = ? AND kind <> 'root' AND id > ? ORDER BY id LIMIT ${REWRITE_PAGE})
  ORDER BY id LIMIT ${REWRITE_PAGE}`;

/**
 * Moves up to 200 of an app's links from one origin to another, in ID order
 * after `after`: every destination of theirs that is on it, and no other.
 * Root slugs are left alone. No link IDs are bound as parameters: the page is
 * bounded by its first and last ID.
 */
export async function rewriteOrigin(db: Db, actor: Actor, appId: string, from: string, to: string, after: string, now: number): Promise<RewriteResult | { error: ErrorCode }> {
  const page = await db.all<{ id: string }>(REWRITE_FIRST, appId, from, after, appId, from, after, appId, from, after);
  const lastRow = page.at(-1);
  if (!lastRow) return { updated: 0, skipped: [], next: null };
  const last = lastRow.id;
  const g = guard(actor);
  const tag = actorTag(actor);
  // The links this request moves carry a marker of its own in updated_by until the end of the
  // batch, so the audit row lists exactly them, never a link another write moved meanwhile.
  const marker = `rewrite:${randomFrom(SLUG_ALPHABET, 20)}`;
  const there = onOrigin(appId, from, after, last);

  const results = await db.batch([
    db.stmt(
      `UPDATE OR IGNORE links
          SET url = CASE WHEN origin = ? THEN ? || substr(url, length(?) + 1) ELSE url END,
              origin = CASE WHEN origin = ? THEN ? ELSE origin END,
              ios_url = CASE WHEN ios_origin = ? THEN ? || substr(ios_url, length(?) + 1) ELSE ios_url END,
              ios_origin = CASE WHEN ios_origin = ? THEN ? ELSE ios_origin END,
              android_url = CASE WHEN android_origin = ? THEN ? || substr(android_url, length(?) + 1) ELSE android_url END,
              android_origin = CASE WHEN android_origin = ? THEN ? ELSE android_origin END,
              version = version + 1, updated_at = ?, updated_by = ?
        WHERE id IN (${there.sql}) AND ${g.sql}`,
      from, to, from, from, to,
      from, to, from, from, to,
      from, to, from, from, to,
      now, marker, ...there.params, ...g.params,
    ),
    // Straight after the UPDATE, changes() counts the links this request moved.
    db.stmt("SELECT changes() AS moved"),
    db.stmt(
      `${AUDIT_INSERT}
       SELECT ?, ?, ?, 'links.rewrite', ?, json_object('from', ?, 'to', ?, 'ids',
              (SELECT json_group_array(id) FROM links WHERE ${MARKED}))
       WHERE EXISTS (SELECT 1 FROM links WHERE ${MARKED})`,
      now, tag, actorIdentity(actor), appId, from, to, marker, marker,
    ),
    db.stmt(`UPDATE links SET updated_by = ? WHERE ${MARKED}`, tag, marker),
    // The links of the range this request left on the old origin, read in the same transaction:
    // a link created or moved there afterwards is no business of this call.
    db.stmt(`SELECT * FROM links WHERE id IN (${there.sql}) ORDER BY id`, ...there.params),
  ]);

  const count = (results[1]?.results[0] as { moved: number } | undefined)?.moved ?? 0;
  const left = (results[4]?.results ?? []) as LinkRow[];
  if (count === 0) {
    const failed = await guardFailure(db, actor);
    if (failed) return { error: failed };
  }
  const tooLong = (origin: string | null, url: string | null): boolean => origin === from && url !== null && to.length + url.length - from.length > MAX_URL_LENGTH;
  const skipped = left.map((r) => ({
    id: r.id,
    reason: tooLong(r.origin, r.url) || tooLong(r.ios_origin, r.ios_url) || tooLong(r.android_origin, r.android_url) ? ("too_long" as const) : ("url_taken" as const),
  }));
  // A link of the page that was deleted meanwhile is neither moved nor skipped.
  return { updated: count, skipped, next: page.length === REWRITE_PAGE ? last : null };
}

/**
 * Restores a deleted, non-sealed link from its audit detail: same ID, path
 * and URL, un-retiring the path for the same app and kind. Administrators only.
 *
 * One condition, `restorable`, covers everything that would stop the link's
 * insert: the guard, the path still belonging to the same app and kind, the ID
 * and path being free, and, for a permanent generated link, its URLs too. The
 * audit row and the path are written on that condition before the insert, so
 * a restore that can't happen, or that another request won, changes nothing.
 */
export async function restoreLink(
  db: Db,
  actor: Actor & { type: "admin" },
  detail: { id: string; app_id: string; kind: LinkKind; path: string; expires_at: number | null; note: string | null } & Urls,
  now: number,
): Promise<CreateOutcome> {
  const tag = actorTag(actor);
  const free: Fragment[] = [
    guard(actor),
    appExists(detail.app_id),
    { sql: "EXISTS (SELECT 1 FROM paths WHERE path = ? AND app_id = ? AND kind = ?)", params: [detail.path, detail.app_id, detail.kind] },
    { sql: "NOT EXISTS (SELECT 1 FROM links WHERE path = ? OR id = ?)", params: [detail.path, detail.id] },
  ];
  if (detail.kind === "generated" && detail.expires_at === null) {
    const same = permanentTo(detail.app_id, detail);
    free.push({ sql: `NOT EXISTS (SELECT 1 FROM links WHERE ${same.sql})`, params: same.params });
  }
  const restorable = allOf(...free);
  const restored = {
    id: detail.id,
    path: detail.path,
    url: detail.url,
    ...(detail.ios_url === null ? {} : { ios_url: detail.ios_url }),
    ...(detail.android_url === null ? {} : { android_url: detail.android_url }),
  };
  const results = await db.batch([
    auditInsert(db, actor, "link.restore", detail.id, restored, restorable, now),
    db.stmt(`UPDATE paths SET retired_at = NULL WHERE path = ? AND ${restorable.sql}`, detail.path, ...restorable.params),
    // No ON CONFLICT: restorable covers every unique constraint of links, so a conflict would be a
    // bug, and the failure rolls the whole batch back.
    db.stmt(
      `INSERT INTO links (id, path, app_id, kind, sealed, url, origin, ios_url, ios_origin, android_url, android_origin, expires_at, note, version, created_by, updated_by, created_at, updated_at)
       SELECT ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ? WHERE ${restorable.sql}`,
      detail.id, detail.path, detail.app_id, detail.kind, detail.url, detail.origin, detail.ios_url, detail.ios_origin, detail.android_url, detail.android_origin, detail.expires_at, detail.note, tag, tag, now, now, ...restorable.params,
    ),
    // Straight after the insert: whether this request made the link. A second restore by the same
    // administrator in the same millisecond finds the first one's row, but inserted nothing.
    db.stmt("SELECT changes() AS created"),
    db.stmt("SELECT * FROM links WHERE id = ?", detail.id),
  ]);
  const created = (results[3]?.results[0] as { created: number } | undefined)?.created === 1;
  const row = (results[4]?.results[0] as LinkRow | undefined) ?? null;
  if (created && row) return { kind: "created", row };
  const failed = await guardFailure(db, actor, detail.app_id);
  if (failed === "not_found") return { kind: "error", code: failed, detail: "The link can't be restored: its app is deleted" };
  return failed ? { kind: "error", code: failed } : { kind: "conflict", row: null };
}
