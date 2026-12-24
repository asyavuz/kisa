// The link object returned by the API and shown in the panel.

import { slugOf } from "../lib/paths";
import type { LinkRow } from "./types";

export interface LinkView {
  id: string;
  kind: LinkRow["kind"];
  sealed: boolean;
  slug: string | null;
  short_url: string | null;
  url: string | null;
  origin: string;
  ios_url: string | null;
  android_url: string | null;
  expires_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Sealed links reveal slug, short URL and every destination only when `reveal` is true,
 * which is only the answer to the create call itself.
 */
export function linkView(row: LinkRow, shortHost: string, reveal = false): LinkView {
  const show = row.sealed === 0 || reveal;
  return {
    id: row.id,
    kind: row.kind,
    sealed: row.sealed === 1,
    slug: show ? slugOf(row.path) : null,
    short_url: show ? `https://${shortHost}/${row.path}` : null,
    url: show ? row.url : null,
    origin: row.origin,
    ios_url: show ? row.ios_url : null,
    android_url: show ? row.android_url : null,
    expires_at: iso(row.expires_at),
    note: row.note,
    created_at: iso(row.created_at) ?? "",
    updated_at: iso(row.updated_at) ?? "",
  };
}
