// Listing an app's links, newest first, with an opaque cursor.

import { base64UrlDecode, base64UrlEncode } from "../lib/encoding";
import type { Db } from "./db";
import type { LinkRow } from "./types";

export interface ListOptions {
  limit: number;
  cursor: string | null;
  origin: string | null;
}

export function encodeCursor(row: Pick<LinkRow, "created_at" | "id">): string {
  return base64UrlEncode(JSON.stringify([row.created_at, row.id]));
}

export function decodeCursor(cursor: string): [number, string] | null {
  const text = base64UrlDecode(cursor);
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    if (Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && typeof v[1] === "string" && /^lnk_[a-z2-7]{12}$/.test(v[1])) {
      return [v[0] as number, v[1]];
    }
  } catch {
    // fall through
  }
  return null;
}

export async function listLinks(db: Db, appId: string, opts: ListOptions): Promise<{ rows: LinkRow[]; next: string | null } | null> {
  let after: [number, string] = [Number.MAX_SAFE_INTEGER, "~"];
  if (opts.cursor !== null) {
    const c = decodeCursor(opts.cursor);
    if (!c) return null;
    after = c;
  }
  // Two fixed queries rather than one with an optional clause: each has its own index.
  const rows =
    opts.origin === null
      ? await db.all<LinkRow>(
          `SELECT * FROM links WHERE app_id = ? AND (created_at, id) < (?, ?)
           ORDER BY created_at DESC, id DESC LIMIT ?`,
          appId, after[0], after[1], opts.limit + 1,
        )
      : await db.all<LinkRow>(
          `SELECT * FROM links WHERE app_id = ? AND origin = ? AND (created_at, id) < (?, ?)
           ORDER BY created_at DESC, id DESC LIMIT ?`,
          appId, opts.origin, after[0], after[1], opts.limit + 1,
        );
  const more = rows.length > opts.limit;
  const page = more ? rows.slice(0, opts.limit) : rows;
  const last = page.at(-1);
  return { rows: page, next: more && last ? encodeCursor(last) : null };
}
