// The admin panel on ADMIN_HOST. See docs/spec.md §8.

import { loadIcon, MAX_ICON_BYTES, parseIcon, removeIcon, setIcon } from "../core/icons";
import { Hono, type Context } from "hono";
import { defineMiddleware } from "hono/handler";
import type { Child } from "hono/jsx";
import type { Bindings, Config } from "../env";
import { readConfig } from "../env";
import type { Deps } from "../deps";
import {
  addAdmin,
  addIdentity,
  createApp,
  createKey, deleteApp,
  moveIdentity,
  parseHosts,
  removeIdentity,
  revokeKey,
  rotateKey,
  signIn,
  updateAdmin,
  updateApp,
  updateKey,
  type AdminRow,
  type Role,
  type Session,
} from "../core/admin";
import { Db, DbUnavailable } from "../core/db";
import { createLink, deleteLink, restoreLink, updateLink, type CreateInput, type LinkChanges } from "../core/links";
import { listLinks } from "../core/list";
import { addMobileApp, listMobileApps, opensInApp, removeMobileApp, updateMobileApp } from "../core/mobile";
import { parseRange, queryCountries, queryStats } from "../core/stats";
import type { AppRow, AppWithIcon, LinkKind, LinkRow } from "../core/types";
import { readLimited } from "../lib/body";
import { isPlatform } from "../lib/mobile";
import { normaliseSlug, SEALED_MIN_SLUG } from "../lib/paths";
import { ApiError, problem, type ErrorCode } from "../lib/problem";
import { parseTimestamp } from "../lib/time";
import { checkDestination, parseOrigin, type Destination } from "../lib/urls";
import { verifyAccess } from "./access";
import { asset } from "./assets";
import {
  AdminsPage, AppKeysPage, AppLinksPage, AppSettingsPage, AppsPage, AppStatsPage, AuditPage, Layout, LinkPage, Message,
  type AdminListRow, type AppSummary, type AuditRow, type CreatedKey, type KeyListRow, type VisitStats,
} from "./views";

type AdminEnv = {
  Bindings: Bindings;
  Variables: { cfg: Config; db: Db; now: number; session: Session };
};
type C = Context<AdminEnv>;

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

/** The security headers on every response of the panel. A file that may be kept (an asset) keeps its cache-control. */
export function withAdminHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  const cache = res.headers.get("cache-control");
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (cache?.startsWith("private,")) out.headers.set("cache-control", cache);
  out.headers.delete("access-control-allow-origin");
  return out;
}

/** The status of an error page, for the errors that aren't 400. */
const PAGE_STATUS: Partial<Record<ErrorCode, number>> = { not_found: 404, forbidden: 403 };

/**
 * The kind and path of a link made in the panel: a generated slug when none
 * is given, a root slug, or a chosen slug under the app's prefix. A sealed
 * link needs a long random slug.
 */
function newLinkPlace(b: Record<string, unknown>, prefix: string): { kind: LinkKind; path: string | null } {
  const sealed = bool(b.sealed) === true;
  const root = bool(b.root) === true;
  const sealedError = new ApiError("invalid_request", `A sealed link needs a random slug of at least ${SEALED_MIN_SLUG} characters`);
  const rawSlug = str(b.slug);
  if (rawSlug === undefined || rawSlug === "") {
    if (root) throw new ApiError("invalid_request", "A root link needs a slug");
    if (sealed) throw sealedError;
    return { kind: "generated", path: null };
  }
  const slug = normaliseSlug(rawSlug);
  if (slug === null) throw new ApiError("invalid_request", "The slug must be 1 to 64 characters from A-Z, a-z, 0-9 and -");
  if (sealed && slug.length < SEALED_MIN_SLUG) throw sealedError;
  return root ? { kind: "root", path: slug } : { kind: "chosen", path: `${prefix}/${slug}` };
}

async function page(c: C, status: number, title: string, body: Child, session: Session | null = null): Promise<Response> {
  const html = await (<Layout title={title} session={session} path={c.req.path}>{body}</Layout>);
  return c.html(`<!DOCTYPE html>${html}`, status as 200);
}

/**
 * Resource isolation on Sec-Fetch-*: same-origin or user-initiated requests
 * are served; a top-level navigation from elsewhere (such as the return from
 * Access sign-in) reaches only '/'; everything else is refused.
 */
export function isolation(req: Request, url: URL): "ok" | "home" | "deny" {
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return "ok";
  const navigate = req.method === "GET" && req.headers.get("sec-fetch-mode") === "navigate" && req.headers.get("sec-fetch-dest") === "document";
  if (navigate && (site === "cross-site" || site === "same-site")) return url.pathname === "/" && url.search === "" ? "ok" : "home";
  return "deny";
}

async function readJson(c: C, max = 64 * 1024): Promise<Record<string, unknown>> {
  const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") throw new ApiError("unsupported_media_type");
  const buf = await readLimited(c.req.raw, max);
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buf));
  } catch {
    throw new ApiError("invalid_request", "The body is not valid JSON");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ApiError("invalid_request", "The body must be a JSON object");
  return v as Record<string, unknown>;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function bool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function expiry(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const t = typeof v === "string" ? parseTimestamp(v) : null;
  if (t === null) throw new ApiError("invalid_request", "The expiry is not a valid date, or is after the year 9999");
  return t;
}

/** A destination typed in the panel, or null for none. */
function destination(raw: unknown, what: string, ownHosts: Set<string>): Destination | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const dest = checkDestination(raw, ownHosts, null);
  if (!dest.ok) throw new ApiError("invalid_request", `${what} must be an absolute http or https URL with a DNS host name, at most 2,048 characters`);
  return dest.value;
}

/**
 * The change of a phone's destination: undefined to leave it. A sealed link's form can't show the
 * current one, so an empty field there leaves it, and a box of its own clears it.
 */
function deviceChange(raw: unknown, clear: unknown, sealed: boolean, what: string, ownHosts: Set<string>): Destination | null | undefined {
  const typed = raw !== undefined && raw !== null && raw !== "";
  if (bool(clear) === true) {
    if (typed) throw new ApiError("invalid_request", `${what} can't be both replaced and removed: untick the box to replace it`);
    return null;
  }
  if (raw === undefined || (sealed && raw === "")) return undefined;
  return destination(raw, what, ownHosts);
}

const IOS_URL = "The iPhone URL";
const ANDROID_URL = "The Android URL";

async function loadApp(c: C, id: string): Promise<AppWithIcon> {
  const app = await c.get("db").first<AppWithIcon>("SELECT a.*, (SELECT tag FROM app_icons i WHERE i.app_id = a.id) AS icon FROM apps a WHERE a.id = ? AND a.deleted_at IS NULL", id);
  if (!app) throw new ApiError("not_found");
  return app;
}

/** An app with the number of its links and of its keys in use, for the head of its pages. */
async function loadAppSummary(c: C, id: string): Promise<AppSummary> {
  const app = await c.get("db").first<AppSummary>(
    `SELECT a.*, (SELECT tag FROM app_icons i WHERE i.app_id = a.id) AS icon,
              (SELECT COUNT(*) FROM links l WHERE l.app_id = a.id) AS links,
            (SELECT COUNT(*) FROM api_keys k WHERE k.app_id = a.id AND k.revoked_at IS NULL) AS keys
       FROM apps a WHERE a.id = ? AND a.deleted_at IS NULL`,
    id,
  );
  if (!app) throw new ApiError("not_found");
  return app;
}

async function loadLink(c: C, id: string): Promise<LinkRow> {
  const link = /^lnk_[a-z2-7]{12}$/.test(id) ? await c.get("db").first<LinkRow>("SELECT * FROM links WHERE id = ?", id) : null;
  if (!link) throw new ApiError("not_found");
  return link;
}

/** The names behind actor tags (core/types.ts, actorTag): administrators by name, keys by label. */
async function actorNames(c: C, tags: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(tags)];
  const ids = (prefix: string): string => JSON.stringify(unique.filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length)));
  const rows = await c.get("db").all<{ tag: string; name: string }>(
    `SELECT 'admin:' || id AS tag, name FROM admins WHERE id IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT 'key:' || id AS tag, label AS name FROM api_keys WHERE id IN (SELECT value FROM json_each(?))`,
    ids("admin:"), ids("key:"),
  );
  return new Map(rows.map((r) => [r.tag, r.name]));
}

async function statsFor(c: C, app: AppRow, linkId: string | null): Promise<{ stats: VisitStats | null; error: string | null }> {
  const parsed = parseRange(c.req.query("from") ?? null, c.req.query("to") ?? null, c.get("now"));
  if (!parsed.ok) return { stats: null, error: parsed.error };
  const range = parsed.range;
  const sql = c.env.VISITS_SQL;
  if (!sql) return { stats: null, error: "Stats are not configured: add the analytics SQL binding (VISITS_SQL)." };
  try {
    const [stats, world] = await Promise.all([queryStats(sql, app.id, linkId, range, false), queryCountries(sql, app.id, linkId, range)]);
    return { stats: { ...stats, world }, error: null };
  } catch {
    return { stats: null, error: "Stats are temporarily unavailable." };
  }
}

export function buildAdmin(deps: Deps): Hono<AdminEnv> {
  const admin = new Hono<AdminEnv>();

  admin.onError(async (err, c) => {
    const isApi = c.req.path.startsWith("/api/");
    if (err instanceof ApiError) {
      if (isApi) return problem(err.code, err.message, err.extra);
      const status = PAGE_STATUS[err.code] ?? 400;
      return page(c, status, "Error", <Message title={status === 404 ? "Not found" : "That didn't work"} text={err.message} />, c.get("session") ?? null);
    }
    if (err instanceof DbUnavailable) {
      return isApi ? problem("unavailable") : page(c, 503, "Unavailable", <Message title="Temporarily unavailable" text="The database didn't answer. Try again shortly." />);
    }
    return isApi ? problem("internal") : page(c, 500, "Error", <Message title="Something went wrong" text="Try again. If it keeps happening, check the Worker's logs." />);
  });
  admin.notFound((c) => (c.req.path.startsWith("/api/") ? problem("not_found") : page(c, 404, "Not found", <Message title="Not found" text="There's nothing here." />, c.get("session") ?? null)));

  admin.use(
    "*",
    defineMiddleware<AdminEnv>(async (c, next) => {
      const cfg = readConfig(c.env);
      c.set("cfg", cfg);
      c.set("now", deps.now());
      c.set("db", new Db(c.env.DB));
      const url = new URL(c.req.url);

      if (!cfg.access && !cfg.devAdminEmail) {
        c.res = await page(c, 500, "Not configured", <Message title="The admin panel isn't configured" text="Set ACCESS_TEAM_DOMAIN, ACCESS_AUD and ACCESS_IDPS (see the README)." />);
        return;
      }
      const iso = isolation(c.req.raw, url);
      if (iso === "home") {
        c.res = c.redirect("/", 302);
        return;
      }
      if (iso === "deny") {
        c.res = c.text("Forbidden", 403);
        return;
      }

      const identity = cfg.devAdminEmail
        ? { ok: true as const, identity: { email: cfg.devAdminEmail, idpId: "dev" } }
        : await verifyAccess(c.req.raw, cfg, deps, c.executionCtx);
      if (!identity.ok) {
        c.res = await page(c, 403, "Forbidden", <Message title="Access denied" text="Your Cloudflare Access session couldn't be verified. Sign in again." />);
        return;
      }
      const bootstrapEmails = cfg.devAdminEmail ? [...cfg.adminEmails, cfg.devAdminEmail] : cfg.adminEmails;
      const session = await signIn(c.get("db"), identity.identity.email, identity.identity.idpId, bootstrapEmails, c.get("now"), (p) => {
        c.executionCtx.waitUntil(p);
      });
      if (!session) {
        c.res = await page(c, 403, "Forbidden", <Message title="Not an administrator" text={`${identity.identity.email} isn't an administrator of this installation.`} />);
        return;
      }
      c.set("session", session);

      if (c.req.method !== "GET" && c.req.method !== "HEAD") {
        if (c.req.header("sec-fetch-site") !== "same-origin") {
          c.res = problem("forbidden", "Changes must come from this panel");
          return;
        }
        const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
        if (c.req.method !== "DELETE" && type !== "application/json") {
          c.res = problem("unsupported_media_type");
          return;
        }
      }
      await next();
    }),
  );

  // --- Assets ---------------------------------------------------------------
  // Each file's name changes with its content, so the browser may keep it.
  admin.get("/assets/:name", (c) => asset(c.req.param("name")) ?? c.text("Not found", 404));

  // An app's own icon: its address changes with the picture, so the browser may keep it.
  admin.get("/apps/:id/icon/:tag", async (c) => {
    const png = await loadIcon(c.get("db"), c.req.param("id"), c.req.param("tag"));
    if (!png) return c.text("Not found", 404);
    return new Response(png, { headers: { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" } });
  });

  // --- Pages ----------------------------------------------------------------
  admin.get("/", async (c) => {
    const apps = await c.get("db").all<AppSummary>(
      `SELECT a.*, (SELECT tag FROM app_icons i WHERE i.app_id = a.id) AS icon,
              (SELECT COUNT(*) FROM links l WHERE l.app_id = a.id) AS links,
              (SELECT COUNT(*) FROM api_keys k WHERE k.app_id = a.id AND k.revoked_at IS NULL) AS keys
         FROM apps a WHERE a.deleted_at IS NULL ORDER BY a.name`,
    );
    const s = c.get("session");
    const cfg = c.get("cfg");
    const owner = s.admin.role === "owner";
    const bootstrapSet = owner && cfg.adminEmails.length > 0 && !cfg.devAdminEmail;
    return page(c, 200, "Apps", <AppsPage apps={apps} bootstrapSet={bootstrapSet} ignoredSettings={owner ? cfg.ignoredSettings : []} />, s);
  });

  admin.get("/apps/:id", async (c) => {
    const app = await loadAppSummary(c, c.req.param("id"));
    const db = c.get("db");
    const originRaw = c.req.query("origin")?.trim();
    const origin = originRaw ? parseOrigin(originRaw) : null;
    // Say what is wrong with a filter or a page instead of quietly showing something else.
    let listError: string | null = null;
    let list: Awaited<ReturnType<typeof listLinks>> = null;
    if (originRaw && origin === null) listError = "That isn't an origin: give the scheme and host only, such as https://example.com.";
    else {
      list = await listLinks(db, app.id, { limit: 50, cursor: c.req.query("cursor") ?? null, origin });
      if (!list) listError = "That page of links doesn't exist.";
    }
    return page(
      c, 200, app.name,
      <AppLinksPage app={app} links={list?.rows ?? []} nextCursor={list?.next ?? null} origin={origin} listError={listError} shortHost={c.get("cfg").shortHost} now={c.get("now")} />,
      c.get("session"),
    );
  });

  admin.get("/apps/:id/keys", async (c) => {
    const app = await loadAppSummary(c, c.req.param("id"));
    const keys = await c.get("db").all<KeyListRow>(
      `SELECT k.id, k.label, k.allowed_hosts, k.created_at, k.created_by, a.name AS creator, k.revoked_at, k.last_used_at
         FROM api_keys k LEFT JOIN admins a ON a.id = k.created_by WHERE k.app_id = ? ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`,
      app.id,
    );
    const { shortHost, apiHost } = c.get("cfg");
    // The panel's own scheme and port: https in production, and what `wrangler dev` listens on locally.
    const { protocol, port } = new URL(c.req.url);
    const apiOrigin = `${protocol}//${apiHost}${port && ":"}${port}`;
    return page(c, 200, `${app.name}: keys`, <AppKeysPage app={app} keys={keys} shortHost={shortHost} apiOrigin={apiOrigin} />, c.get("session"));
  });

  admin.get("/apps/:id/settings", async (c) => {
    const app = await loadAppSummary(c, c.req.param("id"));
    const mobile = await listMobileApps(c.get("db"), app.id);
    return page(c, 200, `${app.name}: settings`, <AppSettingsPage app={app} mobile={mobile} shortHost={c.get("cfg").shortHost} />, c.get("session"));
  });

  admin.get("/apps/:id/find", async (c) => {
    const app = await loadApp(c, c.req.param("id"));
    const q = (c.req.query("q") ?? "").trim();
    const db = c.get("db");
    let link: { id: string } | null = null;
    if (/^lnk_[a-z2-7]{12}$/.test(q)) link = await db.first("SELECT id FROM links WHERE id = ? AND app_id = ?", q, app.id);
    const slug = normaliseSlug(q);
    if (!link && slug) {
      link = await db.first("SELECT id FROM links WHERE app_id = ? AND path IN (?, ?)", app.id, `${app.prefix}/${slug}`, slug);
    }
    if (!link) throw new ApiError("not_found", "No link of this app has that slug or ID.");
    return c.redirect(`/links/${link.id}`, 302);
  });

  admin.get("/apps/:id/stats", async (c) => {
    const app = await loadAppSummary(c, c.req.param("id"));
    const { stats, error } = app.analytics ? await statsFor(c, app, null) : { stats: null, error: "Analytics are off for this app." };
    const inApp = (await listMobileApps(c.get("db"), app.id)).length > 0;
    return page(c, 200, `${app.name}: visits`, <AppStatsPage app={app} stats={stats} error={error} inApp={inApp} shortHost={c.get("cfg").shortHost} />, c.get("session"));
  });

  admin.get("/links/:id", async (c) => {
    const link = await loadLink(c, c.req.param("id"));
    const app = await loadApp(c, link.app_id);
    const { stats, error } = app.analytics ? await statsFor(c, app, link.id) : { stats: null, error: null };
    const names = await actorNames(c, [link.created_by, link.updated_by]);
    const inApp = app.analytics === 1 && opensInApp(link, await listMobileApps(c.get("db"), app.id));
    return page(c, 200, `Link ${link.id}`, <LinkPage link={link} app={app} shortHost={c.get("cfg").shortHost} stats={stats} statsError={error} inApp={inApp} now={c.get("now")} names={names} />, c.get("session"));
  });

  admin.get("/admins", async (c) => {
    const s = c.get("session");
    if (s.admin.role !== "owner") throw new ApiError("forbidden", "Only owners can manage administrators.");
    const db = c.get("db");
    const admins = await db.all<AdminRow>("SELECT * FROM admins ORDER BY disabled_at IS NOT NULL, role DESC, name");
    const ids = await db.all<{ admin_id: string; email: string; last_seen_at: number | null; last_idp_id: string | null }>(
      "SELECT admin_id, email, last_seen_at, last_idp_id FROM admin_identities ORDER BY email",
    );
    const rows: AdminListRow[] = admins.map((a) => ({ ...a, identities: ids.filter((i) => i.admin_id === a.id) }));
    const keys = await db.all<CreatedKey & { created_by: string }>("SELECT id, app_id, label, created_by FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at");
    const apps = await db.all<{ id: string; name: string; created_by: string }>("SELECT id, name, created_by FROM apps WHERE deleted_at IS NULL ORDER BY name");
    const keysBy = new Map<string, CreatedKey[]>();
    for (const k of keys) keysBy.set(k.created_by, [...(keysBy.get(k.created_by) ?? []), k]);
    const appsBy = new Map<string, { id: string; name: string }[]>();
    for (const app of apps) appsBy.set(app.created_by, [...(appsBy.get(app.created_by) ?? []), app]);
    return page(c, 200, "Administrators", <AdminsPage admins={rows} session={s} keysBy={keysBy} appsBy={appsBy} />, s);
  });

  admin.get("/audit", async (c) => {
    const db = c.get("db");
    const actor = c.req.query("actor")?.trim() || null;
    const beforeRaw = Number(c.req.query("before") ?? "");
    const before = Number.isSafeInteger(beforeRaw) && beforeRaw > 0 ? beforeRaw : Number.MAX_SAFE_INTEGER;
    const rows = actor
      ? await db.all<AuditRow>("SELECT * FROM audit_log WHERE id < ? AND actor = ? ORDER BY id DESC LIMIT 100", before, actor)
      : await db.all<AuditRow>("SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT 100", before);
    const deleted = rows.flatMap((r) => {
      if (r.action !== "link.delete" || !r.target || !r.detail) return [];
      const d = JSON.parse(r.detail) as { app_id: string; sealed?: boolean };
      return d.sealed ? [] : [{ auditId: r.id, linkId: r.target, appId: d.app_id }];
    });
    const live = deleted.length
      ? new Set(
          (await db.all<{ id: string }>("SELECT id FROM links WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(deleted.map((r) => r.linkId)))).map(
            (r) => r.id,
          ),
        )
      : new Set<string>();
    // Nor can the links of a deleted app be restored.
    const gone = deleted.length ? new Set((await db.all<{ id: string }>("SELECT id FROM apps WHERE deleted_at IS NOT NULL")).map((r) => r.id)) : new Set<string>();
    const restorable = new Set(deleted.filter((r) => !live.has(r.linkId) && !gone.has(r.appId)).map((r) => r.auditId));
    const names = await actorNames(c, rows.map((r) => r.actor));
    return page(c, 200, "Audit log", <AuditPage rows={rows} actor={actor} before={before} restorable={restorable} names={names} />, c.get("session"));
  });

  // --- JSON actions ---------------------------------------------------------
  admin.post("/api/apps", async (c) => {
    const b = await readJson(c);
    const app = await createApp(c.get("db"), c.get("session"), { id: str(b.id) ?? "", name: str(b.name) ?? "", prefix: str(b.prefix) ?? "", analytics: bool(b.analytics) ?? false }, c.get("now"));
    return c.json({ redirect: `/apps/${app.id}` });
  });

  admin.patch("/api/apps/:id", async (c) => {
    const b = await readJson(c);
    const changes: { name?: string; analytics?: boolean; suspended?: boolean } = {};
    const name = str(b.name);
    const analytics = bool(b.analytics);
    const suspended = bool(b.suspended);
    if (name !== undefined) changes.name = name;
    if (analytics !== undefined) changes.analytics = analytics;
    if (suspended !== undefined) changes.suspended = suspended;
    await updateApp(c.get("db"), c.get("session"), c.req.param("id"), changes, c.get("now"));
    return c.json({ ok: true });
  });

  admin.delete("/api/apps/:id", async (c) => {
    await deleteApp(c.get("db"), c.get("session"), c.req.param("id"), c.get("now"));
    return c.json({ redirect: "/" });
  });

  admin.put("/api/apps/:id/icon", async (c) => {
    // Base64 takes four characters for three bytes.
    const b = await readJson(c, Math.ceil(MAX_ICON_BYTES / 3) * 4 + 1024);
    await setIcon(c.get("db"), c.get("session"), c.req.param("id"), parseIcon(b.icon), c.get("now"));
    return c.json({ ok: true });
  });

  admin.delete("/api/apps/:id/icon", async (c) => {
    await removeIcon(c.get("db"), c.get("session"), c.req.param("id"), c.get("now"));
    return c.json({ ok: true });
  });

  admin.post("/api/apps/:id/mobile", async (c) => {
    const b = await readJson(c);
    if (!isPlatform(b.platform)) throw new ApiError("invalid_request", "platform must be ios or android");
    await addMobileApp(c.get("db"), c.get("session"), c.req.param("id"), b.platform, b, c.get("cfg").ownHosts, c.get("now"));
    return c.json({ ok: true });
  });

  admin.patch("/api/apps/:id/mobile/:mobile", async (c) => {
    await updateMobileApp(c.get("db"), c.get("session"), c.req.param("id"), c.req.param("mobile"), await readJson(c), c.get("cfg").ownHosts, c.get("now"));
    return c.json({ ok: true });
  });

  admin.delete("/api/apps/:id/mobile/:mobile", async (c) => {
    await removeMobileApp(c.get("db"), c.get("session"), c.req.param("id"), c.req.param("mobile"), c.get("now"));
    return c.json({ ok: true });
  });

  admin.post("/api/apps/:id/keys", async (c) => {
    const b = await readJson(c);
    const hosts = parseHosts(b.allowed_hosts, c.get("cfg").ownHosts);
    const k = await createKey(c.get("db"), c.get("session"), c.req.param("id"), str(b.label) ?? null, hosts, c.get("now"));
    return c.json({ secret: k.key, secret_title: "Your new key", secret_label: "Copy this key now. It won't be shown again.", redirect: `/apps/${c.req.param("id")}/keys` });
  });

  admin.post("/api/keys/:id/rotate", async (c) => {
    const k = await rotateKey(c.get("db"), c.get("session"), c.req.param("id"), c.get("now"));
    return c.json({ secret: k.key, secret_title: "The key is rotated", secret_label: "Copy the new key now. It won't be shown again. The old key no longer works." });
  });

  admin.post("/api/keys/:id/revoke", async (c) => {
    await revokeKey(c.get("db"), c.get("session"), c.req.param("id"), c.get("now"));
    return c.json({ ok: true });
  });

  admin.patch("/api/keys/:id", async (c) => {
    const b = await readJson(c);
    const changes: { label?: string | null; hosts?: string[] } = {};
    if (b.allowed_hosts !== undefined) changes.hosts = parseHosts(b.allowed_hosts, c.get("cfg").ownHosts);
    if (b.label !== undefined) changes.label = str(b.label) ?? null;
    await updateKey(c.get("db"), c.get("session"), c.req.param("id"), changes, c.get("now"));
    return c.json({ ok: true });
  });

  admin.post("/api/apps/:id/links", async (c) => {
    const app = await loadApp(c, c.req.param("id"));
    const b = await readJson(c);
    const cfg = c.get("cfg");
    const place = newLinkPlace(b, app.prefix);
    const note = str(b.note) ?? null;
    if (note !== null && note.length > 500) throw new ApiError("invalid_request", "The note can be at most 500 characters");
    const dest = checkDestination(b.url, cfg.ownHosts, null);
    if (!dest.ok) throw new ApiError("invalid_request", "The URL must be an absolute http or https URL with a DNS host name, at most 2,048 characters");
    const input: CreateInput = {
      ...place,
      dest: dest.value,
      ios: destination(b.ios_url, IOS_URL, cfg.ownHosts),
      android: destination(b.android_url, ANDROID_URL, cfg.ownHosts),
      expiresAt: expiry(b.expires_at), note,
      sealed: bool(b.sealed) === true,
    };
    const out = await createLink(c.get("db"), c.get("session").actor, app.id, input, c.get("now"));
    if (out.kind === "conflict") throw new ApiError("slug_taken", "That slug is already taken");
    if (out.kind === "error") throw new ApiError(out.code, out.detail);
    const shortUrl = `https://${cfg.shortHost}/${out.row.path}`;
    return out.row.sealed
      ? c.json({ secret: shortUrl, secret_title: "Your sealed link", secret_label: "Copy this short URL now. It won't be shown again.", redirect: `/links/${out.row.id}` })
      : c.json({ redirect: `/links/${out.row.id}` });
  });

  admin.patch("/api/links/:id", async (c) => {
    const link = await loadLink(c, c.req.param("id"));
    const b = await readJson(c);
    const changes: LinkChanges = {};
    // A sealed link's URL field starts empty and means "keep it"; any other link's can't be emptied.
    if (b.url === "" && link.sealed !== 1) throw new ApiError("invalid_request", "The destination URL can't be empty");
    if (str(b.url)) {
      const dest = checkDestination(b.url, c.get("cfg").ownHosts, null);
      if (!dest.ok) throw new ApiError("invalid_request", "The URL must be an absolute http or https URL with a DNS host name");
      changes.dest = dest.value;
    }
    changes.ios = deviceChange(b.ios_url, b.clear_ios, link.sealed === 1, IOS_URL, c.get("cfg").ownHosts);
    changes.android = deviceChange(b.android_url, b.clear_android, link.sealed === 1, ANDROID_URL, c.get("cfg").ownHosts);
    // The form sends only what the person changed: the expiry changes only when "Keep the current expiry" was unticked.
    if (bool(b.keep_expiry) === false) changes.expiresAt = expiry(b.expires_at);
    if (b.note !== undefined) {
      const note = str(b.note) ?? null;
      if (note !== null && note.length > 500) throw new ApiError("invalid_request", "The note can be at most 500 characters");
      changes.note = note;
    }
    const out = await updateLink(c.get("db"), c.get("session").actor, link, changes, c.get("now"));
    if (out.kind === "error") throw new ApiError(out.code, out.detail);
    return c.json({ ok: true });
  });

  admin.delete("/api/links/:id", async (c) => {
    const link = await loadLink(c, c.req.param("id"));
    const out = await deleteLink(c.get("db"), c.get("session").actor, link, c.get("now"));
    if (out.kind === "error") throw new ApiError(out.code, out.detail);
    return c.json({ redirect: `/apps/${link.app_id}` });
  });

  admin.post("/api/audit/:id/restore", async (c) => {
    const id = Number(c.req.param("id"));
    const row = Number.isSafeInteger(id) ? await c.get("db").first<AuditRow>("SELECT * FROM audit_log WHERE id = ? AND action = 'link.delete'", id) : null;
    if (!row?.detail) throw new ApiError("not_found");
    const d = JSON.parse(row.detail) as { id: string; app_id: string; kind: LinkKind; sealed: boolean; path?: string; url?: string; origin: string; ios_url?: string; android_url?: string; expires_at: number | null; note?: string | null };
    if (d.sealed || !d.path || !d.url) throw new ApiError("forbidden", "Sealed links can't be restored; the app creates them again");
    // The same checks as any destination: a host that has since become one of Kısa's own would loop.
    const [dest, ios, android] = [d.url, d.ios_url, d.android_url].map((url) => (url === undefined ? null : checkDestination(url, c.get("cfg").ownHosts, null)));
    if (!dest?.ok || ios?.ok === false || android?.ok === false) {
      throw new ApiError("invalid_request", "The link can't be restored: its destination is no longer allowed");
    }
    const out = await restoreLink(c.get("db"), c.get("session").actor, { id: d.id, app_id: d.app_id, kind: d.kind, path: d.path, url: d.url, origin: d.origin, ios_url: d.ios_url ?? null, ios_origin: ios?.value.origin ?? null, android_url: d.android_url ?? null, android_origin: android?.value.origin ?? null, expires_at: d.expires_at, note: d.note ?? null }, c.get("now"));
    if (out.kind === "error") throw new ApiError(out.code, out.detail);
    if (out.kind !== "created") throw new ApiError("slug_taken", "The link can't be restored: its slug or URL is in use again");
    return c.json({ redirect: `/links/${d.id}` });
  });

  admin.post("/api/admins", async (c) => {
    const b = await readJson(c);
    const emails = Array.isArray(b.emails) ? b.emails.filter((e): e is string => typeof e === "string") : [];
    await addAdmin(c.get("db"), c.get("session"), { name: str(b.name) ?? "", role: (str(b.role) ?? "admin") as Role, emails }, c.get("now"));
    return c.json({ ok: true });
  });

  admin.patch("/api/admins/:id", async (c) => {
    const b = await readJson(c);
    const changes: { name?: string; role?: Role; disabled?: boolean } = {};
    const name = str(b.name);
    const role = str(b.role);
    const disabled = bool(b.disabled);
    if (name !== undefined) changes.name = name;
    if (role !== undefined) changes.role = role as Role;
    if (disabled !== undefined) changes.disabled = disabled;
    await updateAdmin(c.get("db"), c.get("session"), c.req.param("id"), changes, c.get("now"));
    return c.json({ ok: true });
  });

  admin.post("/api/admins/:id/identities", async (c) => {
    const b = await readJson(c);
    await addIdentity(c.get("db"), c.get("session"), c.req.param("id"), b.email, c.get("now"));
    return c.json({ ok: true });
  });

  admin.delete("/api/identities/:email", async (c) => {
    await removeIdentity(c.get("db"), c.get("session"), c.req.param("email"), c.get("now"));
    return c.json({ ok: true });
  });

  admin.post("/api/identities/:email/move", async (c) => {
    const b = await readJson(c);
    await moveIdentity(c.get("db"), c.get("session"), c.req.param("email"), str(b.admin_id) ?? "", c.get("now"));
    return c.json({ ok: true });
  });

  return admin;
}
