// Audit detail for links. Sealed links never put their path or URL here.

import { sha256Hex } from "../lib/encoding";
import type { LinkRow } from "./types";

export interface LinkDetail {
  id: string;
  app_id: string;
  kind: LinkRow["kind"];
  sealed: boolean;
  origin: string;
  path?: string;
  url?: string;
  url_sha256?: string;
  expires_at: number | null;
  note?: string | null;
}

export async function linkDetail(
  row: Pick<LinkRow, "id" | "app_id" | "kind" | "sealed" | "origin" | "path" | "url" | "expires_at" | "note">,
): Promise<LinkDetail> {
  const base = { id: row.id, app_id: row.app_id, kind: row.kind, sealed: row.sealed === 1, origin: row.origin, expires_at: row.expires_at };
  return row.sealed === 1
    ? { ...base, url_sha256: await sha256Hex(row.url) }
    : { ...base, path: row.path, url: row.url, note: row.note };
}

export const AUDIT_INSERT = "INSERT INTO audit_log (at, actor, identity, action, target, detail)";
