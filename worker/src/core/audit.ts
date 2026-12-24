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
  /** The destinations for iPhone and Android, only where the link has them. */
  ios_url?: string;
  ios_origin?: string;
  ios_url_sha256?: string;
  android_url?: string;
  android_origin?: string;
  android_url_sha256?: string;
  expires_at: number | null;
  note?: string | null;
}

export async function linkDetail(
  row: Pick<LinkRow, "id" | "app_id" | "kind" | "sealed" | "origin" | "path" | "url" | "ios_url" | "ios_origin" | "android_url" | "android_origin" | "expires_at" | "note">,
): Promise<LinkDetail> {
  const base = { id: row.id, app_id: row.app_id, kind: row.kind, sealed: row.sealed === 1, origin: row.origin, expires_at: row.expires_at };
  if (row.sealed === 1) {
    return {
      ...base,
      url_sha256: await sha256Hex(row.url),
      ...(row.ios_url !== null && row.ios_origin !== null ? { ios_origin: row.ios_origin, ios_url_sha256: await sha256Hex(row.ios_url) } : {}),
      ...(row.android_url !== null && row.android_origin !== null ? { android_origin: row.android_origin, android_url_sha256: await sha256Hex(row.android_url) } : {}),
    };
  }
  return {
    ...base,
    path: row.path,
    url: row.url,
    ...(row.ios_url === null ? {} : { ios_url: row.ios_url }),
    ...(row.android_url === null ? {} : { android_url: row.android_url }),
    note: row.note,
  };
}

export const AUDIT_INSERT = "INSERT INTO audit_log (at, actor, identity, action, target, detail)";
