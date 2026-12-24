// The short host: redirects, and the files that name the apps that open its links. See docs/decisions.md §2 ("Redirects").

import type { Config } from "../env";
import { matchesPattern, type Platform } from "../lib/mobile";
import { parseShortPath, slugOf } from "../lib/paths";
import { classifyBrowser, classifyDevice, countryCode, referrerDomain, visitorPlatform } from "../lib/ua";
import { ASSOCIATION_FILES, associationFile } from "./wellknown";

// HTTPS only, remembered for a year by browsers (each host alone: its siblings in the zone are not Kısa's).
const BASE_HEADERS = {
  "cache-control": "private, no-store",
  "strict-transport-security": "max-age=31536000",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
};

function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...BASE_HEADERS, "content-type": "text/plain; charset=utf-8", ...extra } });
}

function unavailable(): Response {
  return text(503, "Temporarily unavailable\n", { "retry-after": "60" });
}

// The files of wellknown.ts are allowed, should a system that checks them ask here first.
const ROBOTS = ["User-agent: *", ...Array.from(ASSOCIATION_FILES.keys(), (path) => "Allow: " + path), "Disallow: /", ""].join("\n");

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { ...BASE_HEADERS, location, ...extra } });
}

function notFound(cfg: Config): Response {
  return cfg.notFoundUrl ? redirect(cfg.notFoundUrl) : text(404, "Not found\n");
}

/** The files at fixed paths, which the path grammar would refuse for their dots; null for any other path. */
async function fixedFile(pathname: string, db: D1Database): Promise<Response | null> {
  if (pathname === "/robots.txt") return text(200, ROBOTS);
  const platform = ASSOCIATION_FILES.get(pathname);
  if (!platform) return null;
  try {
    return text(200, await associationFile(db, platform), { "content-type": "application/json", "cache-control": "public, max-age=300" });
  } catch {
    return unavailable();
  }
}

interface Target {
  id: string;
  kind: string;
  url: string;
  ios_url: string | null;
  android_url: string | null;
  /** JSON: the store pages of the app's mobile apps for the visitor's platform, oldest first. */
  stores: string;
  expires_at: number | null;
  app_id: string;
  analytics: number;
}

/**
 * Where a visitor goes: the link's destination for their phone, else the store page of the oldest
 * mobile app that opens this slug and has one, else the link's own URL.
 */
function destinationOf(target: Target, path: string, platform: Platform | null): string {
  if (platform === null) return target.url;
  const own = platform === "ios" ? target.ios_url : target.android_url;
  if (own !== null) return own;
  if (target.kind !== "chosen") return target.url;
  const stores = JSON.parse(target.stores) as { patterns: string[]; url: string }[];
  const slug = slugOf(path);
  return stores.find((s) => s.patterns.some((p) => matchesPattern(p, slug)))?.url ?? target.url;
}

export async function handleShort(
  request: Request,
  url: URL,
  db: D1Database,
  visits: AnalyticsEngineDataset | undefined,
  cfg: Config,
  now: number,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text(405, "Method not allowed\n", { allow: "GET, HEAD" });
  }
  const fixed = await fixedFile(url.pathname, db);
  if (fixed) return fixed;
  if (url.pathname === "/") return cfg.homeUrl ? redirect(cfg.homeUrl) : notFound(cfg);

  const path = parseShortPath(url.pathname);
  if (path === null) return notFound(cfg);

  const platform = visitorPlatform(request.headers.get("user-agent"));
  let target: Target | null;
  try {
    target = await db
      .prepare(
        `SELECT l.id, l.kind, l.url, l.ios_url, l.android_url, l.expires_at, l.app_id, a.analytics,
                (SELECT json_group_array(json_object('patterns', json(m.patterns), 'url', m.store_url)) FROM
                   (SELECT patterns, store_url FROM mobile_apps
                     WHERE app_id = l.app_id AND platform = ? AND store_url IS NOT NULL ORDER BY created_at, id) m) AS stores
           FROM links l JOIN apps a ON a.id = l.app_id WHERE l.path = ?`,
      )
      .bind(platform, path)
      .first<Target>();
  } catch {
    return unavailable();
  }
  if (!target || (target.expires_at !== null && target.expires_at <= now)) return notFound(cfg);

  if (target.analytics === 1 && request.method === "GET" && visits) {
    try {
      const ua = request.headers.get("user-agent");
      visits.writeDataPoint({
        indexes: [target.id],
        blobs: [
          target.app_id,
          countryCode((request as Request & { cf?: { country?: unknown } }).cf?.country),
          referrerDomain(request.headers.get("referer")),
          classifyDevice(ua),
          classifyBrowser(ua),
        ],
      });
    } catch {
      // Recording a visit never delays or fails a redirect.
    }
  }
  return redirect(destinationOf(target, path, platform));
}
