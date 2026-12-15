// Kısa: one Worker on three hosts. See docs/decisions.md §1.

import { buildAdmin, withAdminHeaders } from "./admin/app";
import { buildApi } from "./api/app";
import { defaultDeps, type Deps } from "./deps";
import { isLocalHost, readConfig, type Bindings } from "./env";
import { problem } from "./lib/problem";
import { handleShort } from "./short/redirect";

const API_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

function withApiHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(API_HEADERS)) out.headers.set(k, v);
  // The names first: deleting while iterating the headers would skip some.
  const cors = Array.from(out.headers.keys()).filter((h) => h.startsWith("access-control-"));
  for (const h of cors) out.headers.delete(h);
  return out;
}

export function createHandler(deps: Deps = defaultDeps): ExportedHandler<Bindings> {
  const api = buildApi(deps);
  const admin = buildAdmin(deps);

  return {
    async fetch(request, env, ctx): Promise<Response> {
      const url = new URL(request.url);
      const host = url.hostname.toLowerCase();
      const cfg = readConfig(env);

      if (url.protocol === "http:" && !isLocalHost(host)) {
        url.protocol = "https:";
        // As every other answer: the URL may hold a sealed slug, so nothing may store it.
        return new Response(null, {
          status: 308,
          headers: { location: url.href, "cache-control": "private, no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" },
        });
      }

      if (host === cfg.shortHost || cfg.shortAliases.includes(host)) {
        return handleShort(request, url, env.DB, env.VISITS, cfg, deps.now());
      }
      if (host === cfg.apiHost) {
        if (url.pathname !== "/v1" && !url.pathname.startsWith("/v1/")) return withApiHeaders(problem("not_found"));
        return withApiHeaders(await api.fetch(request, env, ctx));
      }
      if (host === cfg.adminHost) {
        return withAdminHeaders(await admin.fetch(request, env, ctx));
      }
      return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    },
  };
}

export default createHandler();
