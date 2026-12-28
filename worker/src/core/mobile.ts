// The mobile apps that open an app's links. See docs/spec.md §2 ("Mobile apps") and §6
// ("Statement patterns"): each write is one guarded batch, whose audit row follows changes().

import { newMobileId } from "../lib/encoding";
import { MAX_FINGERPRINTS, MAX_PATTERN_LENGTH, MAX_PATTERNS, matchesPattern, parseFingerprints, parseIdentifier, parsePatterns, type Platform } from "../lib/mobile";
import { slugOf } from "../lib/paths";
import { ApiError } from "../lib/problem";
import { checkDestination } from "../lib/urls";
import { auditIf, type Session } from "./admin";
import type { Db } from "./db";
import { guardFailure } from "./links";
import { allOf, appExists, guard, type Fragment, type LinkRow } from "./types";

export const MAX_MOBILE_APPS = 20;

export interface MobileAppRow {
  id: string;
  app_id: string;
  platform: Platform;
  identifier: string;
  /** JSON arrays. */
  fingerprints: string;
  patterns: string;
  /** Where phones without the app go, for links that match; null for the link's own URL. */
  store_url: string | null;
  version: number;
  created_at: number;
  created_by: string;
  updated_at: number;
  updated_by: string;
}

/** What a form sends; an edit leaves out what it doesn't change. */
export interface MobileAppInput {
  identifier?: unknown;
  fingerprints?: unknown;
  patterns?: unknown;
  store_url?: unknown;
}

type Fields = Pick<MobileAppRow, "identifier" | "fingerprints" | "patterns" | "store_url">;

const APPLIED: Fragment = { sql: "changes() = 1", params: [] };

function identifierOf(platform: Platform, raw: unknown): string {
  const id = parseIdentifier(platform, raw);
  if (id !== null) return id;
  throw new ApiError(
    "invalid_request",
    platform === "ios"
      ? "The app identifier must be a team ID and a bundle ID, such as ABCDE12345.com.example.app"
      : "The package name must look like com.example.app",
  );
}

function fingerprintsOf(platform: Platform, raw: unknown): string {
  if (platform === "ios") return "[]";
  const list = parseFingerprints(raw);
  if (list === null) throw new ApiError("invalid_request", `Give 1 to ${MAX_FINGERPRINTS} SHA-256 certificate fingerprints, each of 32 pairs of hexadecimal digits`);
  return JSON.stringify(list);
}

function patternsOf(raw: unknown): string {
  const list = parsePatterns(raw);
  if (list === null) {
    throw new ApiError("invalid_request", `Give 1 to ${MAX_PATTERNS} slug patterns, each of at most ${MAX_PATTERN_LENGTH} letters, digits, hyphens and question marks; * isn't allowed`);
  }
  return JSON.stringify(list);
}

function storeOf(raw: unknown, ownHosts: Set<string>): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const dest = checkDestination(raw, ownHosts, null);
  if (!dest.ok) throw new ApiError("invalid_request", "The store page must be an absolute http or https URL with a DNS host name, at most 2,048 characters");
  return dest.value.href;
}

function detailOf(row: Fields & Pick<MobileAppRow, "app_id" | "platform">): Record<string, unknown> {
  return {
    app_id: row.app_id,
    platform: row.platform,
    identifier: row.identifier,
    ...(row.platform === "android" ? { fingerprints: JSON.parse(row.fingerprints) as string[] } : {}),
    patterns: JSON.parse(row.patterns) as string[],
    ...(row.store_url === null ? {} : { store_url: row.store_url }),
  };
}

export function listMobileApps(db: Db, appId: string): Promise<MobileAppRow[]> {
  return db.all<MobileAppRow>("SELECT * FROM mobile_apps WHERE app_id = ? ORDER BY created_at, id", appId);
}

/** Whether a phone with one of these apps opens a link in it, without asking Kısa: a chosen slug that one of their patterns has. */
export function opensInApp(link: Pick<LinkRow, "kind" | "path">, apps: Pick<MobileAppRow, "patterns">[]): boolean {
  if (link.kind !== "chosen") return false;
  const slug = slugOf(link.path);
  return apps.some((a) => (JSON.parse(a.patterns) as string[]).some((p) => matchesPattern(p, slug)));
}

/** Whether another entry has the identifier: a phone reads one declaration of an app per site. */
async function identifierTaken(db: Db, platform: Platform, identifier: string, exceptId: string): Promise<boolean> {
  return (await db.first("SELECT id FROM mobile_apps WHERE platform = ? AND identifier = ? AND id <> ?", platform, identifier, exceptId)) !== null;
}

function taken(): ApiError {
  return new ApiError("slug_taken", "That mobile app is already in use here: each can belong to one app of this installation");
}

export async function addMobileApp(db: Db, s: Session, appId: string, platform: Platform, input: MobileAppInput, ownHosts: Set<string>, now: number): Promise<void> {
  const app = await db.first<{ id: string }>("SELECT id FROM apps WHERE id = ? AND deleted_at IS NULL", appId);
  if (!app) throw new ApiError("not_found");
  const row = {
    app_id: appId,
    platform,
    identifier: identifierOf(platform, input.identifier),
    fingerprints: fingerprintsOf(platform, input.fingerprints),
    patterns: patternsOf(input.patterns),
    store_url: storeOf(input.store_url, ownHosts),
  };
  const id = newMobileId();
  const g = allOf(guard(s.actor), appExists(appId));
  const outcome = await db.batchThenFirst<{ done: number }>([
    db.stmt(
      `INSERT INTO mobile_apps (id, app_id, platform, identifier, fingerprints, patterns, store_url, version, created_at, created_by, updated_at, updated_by)
       SELECT ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ? WHERE ${g.sql} AND (SELECT COUNT(*) FROM mobile_apps WHERE app_id = ?) < ?
       ON CONFLICT DO NOTHING`,
      id, appId, platform, row.identifier, row.fingerprints, row.patterns, row.store_url, now, s.admin.id, now, s.admin.id, ...g.params, appId, MAX_MOBILE_APPS,
    ),
    auditIf(db, s, "mobile.add", id, detailOf(row), now, APPLIED),
    db.stmt("SELECT changes() AS done"),
  ]);
  if (outcome?.done === 1) return;
  const failed = await guardFailure(db, s.actor, appId);
  if (failed) throw new ApiError(failed);
  if (await identifierTaken(db, platform, row.identifier, id)) throw taken();
  throw new ApiError("invalid_request", `An app can have at most ${MAX_MOBILE_APPS} mobile apps`);
}

async function loadMobileApp(db: Db, appId: string, id: string): Promise<MobileAppRow> {
  const row = await db.first<MobileAppRow>("SELECT * FROM mobile_apps WHERE id = ? AND app_id = ?", id, appId);
  if (!row) throw new ApiError("not_found");
  return row;
}

/** What a change came to, read in its own batch: whether it was made, and the version there now, null once removed. */
interface Outcome {
  done: number;
  version: number | null;
}
const OUTCOME = "SELECT changes() AS done, (SELECT version FROM mobile_apps WHERE id = ?) AS version";

/** Why a change by an active administrator wasn't made: someone else removed the entry, or changed it. */
function lostTo(outcome: Outcome | null | undefined): ApiError {
  return (outcome?.version ?? null) === null
    ? new ApiError("not_found")
    : new ApiError("edit_conflict", "Someone else changed this at the same time: reload and try again");
}

export async function updateMobileApp(db: Db, s: Session, appId: string, id: string, input: MobileAppInput, ownHosts: Set<string>, now: number): Promise<void> {
  const row = await loadMobileApp(db, appId, id);
  const next: Fields = {
    identifier: input.identifier === undefined ? row.identifier : identifierOf(row.platform, input.identifier),
    fingerprints: input.fingerprints === undefined ? row.fingerprints : fingerprintsOf(row.platform, input.fingerprints),
    patterns: input.patterns === undefined ? row.patterns : patternsOf(input.patterns),
    store_url: input.store_url === undefined ? row.store_url : storeOf(input.store_url, ownHosts),
  };
  if (next.identifier === row.identifier && next.fingerprints === row.fingerprints && next.patterns === row.patterns && next.store_url === row.store_url) return;
  const g = guard(s.actor);
  const outcome = await db.batchThenFirst<Outcome>([
    db.stmt(
      `UPDATE OR IGNORE mobile_apps SET identifier = ?, fingerprints = ?, patterns = ?, store_url = ?, version = version + 1, updated_at = ?, updated_by = ?
        WHERE id = ? AND version = ? AND ${g.sql}`,
      next.identifier, next.fingerprints, next.patterns, next.store_url, now, s.admin.id, id, row.version, ...g.params,
    ),
    auditIf(db, s, "mobile.update", id, { before: detailOf(row), after: detailOf({ ...row, ...next }) }, now, APPLIED),
    db.stmt(OUTCOME, id),
  ]);
  if (outcome?.done === 1) return;
  const failed = await guardFailure(db, s.actor);
  if (failed) throw new ApiError(failed);
  if (outcome?.version === row.version && (await identifierTaken(db, row.platform, next.identifier, id))) throw taken();
  throw lostTo(outcome);
}

export async function removeMobileApp(db: Db, s: Session, appId: string, id: string, now: number): Promise<void> {
  const row = await loadMobileApp(db, appId, id);
  const g = guard(s.actor);
  const outcome = await db.batchThenFirst<Outcome>([
    db.stmt(`DELETE FROM mobile_apps WHERE id = ? AND version = ? AND ${g.sql}`, id, row.version, ...g.params),
    auditIf(db, s, "mobile.remove", id, detailOf(row), now, APPLIED),
    db.stmt(OUTCOME, id),
  ]);
  if (outcome?.done === 1) return;
  const failed = await guardFailure(db, s.actor);
  if (failed) throw new ApiError(failed);
  throw lostTo(outcome);
}
