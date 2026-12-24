// The files in which the short host names the apps that may open its links. A phone reads its
// system's file, over HTTPS and without redirects, and then opens a matching link in the app without
// asking Kısa. See docs/decisions.md §2 ("Mobile apps").

import type { Platform } from "../lib/mobile";

export const ASSOCIATION_FILES: ReadonlyMap<string, Platform> = new Map([
  ["/.well-known/apple-app-site-association", "ios"],
  ["/.well-known/assetlinks.json", "android"],
]);

const OPENS_LINKS = "delegate_permission/common.handle_all_urls";

interface Entry {
  identifier: string;
  fingerprints: string[];
  /** Whole paths: '/k/?????'. */
  paths: string[];
}

function appleFile(entries: Entry[]): unknown {
  // Kısa ignores case in a path; Apple doesn't unless told to.
  const details = entries.map((e) => ({ appIDs: [e.identifier], components: e.paths.map((p) => ({ "/": p, caseSensitive: false })) }));
  return { applinks: { details } };
}

function androidFile(entries: Entry[]): unknown {
  return entries.map((e) => ({
    relation: [OPENS_LINKS],
    target: { namespace: "android_app", package_name: e.identifier, sha256_cert_fingerprints: e.fingerprints },
    relation_extensions: { [OPENS_LINKS]: { dynamic_app_link_components: e.paths.map((p) => ({ "/": p })) } },
  }));
}

/** The JSON of a platform's file. Suspended apps stay in it: their links keep working. */
export async function associationFile(db: D1Database, platform: Platform): Promise<string> {
  const { results } = await db
    .prepare(
      `SELECT a.prefix, m.identifier, m.fingerprints, m.patterns FROM mobile_apps m JOIN apps a ON a.id = m.app_id
        WHERE m.platform = ? ORDER BY m.created_at, m.id`,
    )
    .bind(platform)
    .all<{ prefix: string; identifier: string; fingerprints: string; patterns: string }>();
  const entries = results.map((r) => ({
    identifier: r.identifier,
    fingerprints: JSON.parse(r.fingerprints) as string[],
    paths: (JSON.parse(r.patterns) as string[]).map((p) => `/${r.prefix}/${p}`),
  }));
  return JSON.stringify(platform === "ios" ? appleFile(entries) : androidFile(entries));
}
