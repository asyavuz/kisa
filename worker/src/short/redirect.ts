// The short host: redirects only. See docs/decisions.md §2 ("Redirects").

import type { Config } from "../env";
import { parseShortPath } from "../lib/paths";
import { classifyBrowser, classifyDevice, countryCode, referrerDomain } from "../lib/ua";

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

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { ...BASE_HEADERS, location, ...extra } });
}

function notFound(cfg: Config): Response {
  return cfg.notFoundUrl ? redirect(cfg.notFoundUrl) : text(404, "Not found\n");
}

interface Target {
  id: string;
  url: string;
  expires_at: number | null;
  app_id: string;
  analytics: number;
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
  if (url.pathname === "/robots.txt") return text(200, "User-agent: *\nDisallow: /\n");
  if (url.pathname === "/") return cfg.homeUrl ? redirect(cfg.homeUrl) : notFound(cfg);

  const path = parseShortPath(url.pathname);
  if (path === null) return notFound(cfg);

  let target: Target | null;
  try {
    target = await db
      .prepare(
        "SELECT l.id, l.url, l.expires_at, l.app_id, a.analytics FROM links l JOIN apps a ON a.id = l.app_id WHERE l.path = ?",
      )
      .bind(path)
      .first<Target>();
  } catch {
    return text(503, "Temporarily unavailable\n", { "retry-after": "60" });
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
  return redirect(target.url);
}
