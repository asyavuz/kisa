// An app's own icon, shown in the panel instead of its emblem. The panel's script crops and shrinks
// the chosen picture and draws it anew as a PNG; only that one form is accepted here.

import { toHex } from "../lib/encoding";
import { ApiError } from "../lib/problem";
import { auditIf, type Session } from "./admin";
import type { Db } from "./db";
import { guardFailure } from "./links";
import { guard, type Fragment } from "./types";

/** The width and height of a stored icon: twice the largest size the panel shows. */
export const ICON_SIZE = 144;
export const MAX_ICON_BYTES = 96 * 1024;

const SIGNATURE = "89504e470d0a1a0a";
const APPLIED: Fragment = { sql: "changes() = 1", params: [] };
const DONE = "SELECT changes() AS done";

/** Whether the bytes are one PNG of the icon's size, from its signature to its end with nothing after it. */
export function isIcon(png: Uint8Array): boolean {
  if (png.length > MAX_ICON_BYTES || png.length < 45 || toHex(png.subarray(0, 8)) !== SIGNATURE) return false;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const name = (at: number): string => String.fromCodePoint(...png.subarray(at + 4, at + 8));
  if (view.getUint32(8) !== 13 || name(8) !== "IHDR" || view.getUint32(16) !== ICON_SIZE || view.getUint32(20) !== ICON_SIZE) return false;
  // Each chunk is its length, its name, its data and a checksum.
  let at = 8;
  while (at + 12 <= png.length) {
    const next = at + 12 + view.getUint32(at);
    if (name(at) === "IEND") return next === png.length;
    at = next;
  }
  return false;
}

/** The PNG of a base64 text, or an error that says what is wrong. */
export function parseIcon(raw: unknown): Uint8Array {
  let png: Uint8Array | null = null;
  try {
    if (typeof raw === "string") png = Uint8Array.from(atob(raw), (ch) => ch.codePointAt(0) ?? 0);
  } catch {
    png = null;
  }
  if (!png || !isIcon(png)) throw new ApiError("invalid_request", `The icon must be a PNG of ${ICON_SIZE} × ${ICON_SIZE} pixels, at most 96 KB`);
  return png;
}

export async function setIcon(db: Db, s: Session, appId: string, png: Uint8Array, now: number): Promise<void> {
  const tag = toHex(await crypto.subtle.digest("SHA-256", png)).slice(0, 16);
  const g = guard(s.actor);
  const outcome = await db.batchThenFirst<{ done: number }>([
    db.stmt(
      `INSERT INTO app_icons (app_id, tag, png, updated_at, updated_by)
       SELECT id, ?, ?, ?, ? FROM apps WHERE id = ? AND deleted_at IS NULL AND ${g.sql}
       ON CONFLICT (app_id) DO UPDATE SET tag = excluded.tag, png = excluded.png, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      tag, png, now, s.admin.id, appId, ...g.params,
    ),
    auditIf(db, s, "app.icon_set", appId, null, now, APPLIED),
    db.stmt(DONE),
  ]);
  if (outcome?.done !== 1) throw new ApiError((await guardFailure(db, s.actor)) ?? "not_found");
}

export async function removeIcon(db: Db, s: Session, appId: string, now: number): Promise<void> {
  const g = guard(s.actor);
  const outcome = await db.batchThenFirst<{ done: number }>([
    db.stmt(`DELETE FROM app_icons WHERE app_id = ? AND ${g.sql}`, appId, ...g.params),
    auditIf(db, s, "app.icon_remove", appId, null, now, APPLIED),
    db.stmt(DONE),
  ]);
  if (outcome?.done !== 1) throw new ApiError((await guardFailure(db, s.actor)) ?? "not_found");
}

/** The picture at this address; null if the app has none, or another one by now. */
export async function loadIcon(db: Db, appId: string, tag: string): Promise<Uint8Array | null> {
  const row = await db.first<{ png: ArrayLike<number> }>("SELECT png FROM app_icons WHERE app_id = ? AND tag = ?", appId, tag);
  return row ? Uint8Array.from(row.png) : null;
}
