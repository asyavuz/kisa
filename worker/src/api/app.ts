// The app API on API_HOST, under /v1. See docs/spec.md §3 and §4.

import { Hono, type Context } from "hono";
import { defineMiddleware } from "hono/handler";
import type { Bindings, Config } from "../env";
import { readConfig } from "../env";
import { Db, DbUnavailable } from "../core/db";
import { createLink, deleteLink, rewriteOrigin, updateLink, type CreateInput, type CreateOutcome } from "../core/links";
import { listLinks } from "../core/list";
import { parseRange, queryStats } from "../core/stats";
import type { Actor, AppRow, LinkRow } from "../core/types";
import { linkView } from "../core/view";
import { readLimited } from "../lib/body";
import { keyMatches, parseKeyId } from "../lib/keys";
import { normaliseSlug, SEALED_MIN_SLUG } from "../lib/paths";
import { ApiError, problem, problemBody, STATUS, type ErrorCode } from "../lib/problem";
import { parseTimestamp } from "../lib/time";
import { checkDestination, formatAllowEntry, loadAllowList, parseOrigin, urlAllowed, type AllowEntry, type Destination } from "../lib/urls";
import type { Deps } from "../deps";
import { VERSION } from "../version";

const BODY_LIMIT = 16 * 1024;
/** Room for 20 links with three URLs of 2,048 characters and a note each. */
const BATCH_BODY_LIMIT = 160 * 1024;
const BATCH_MAX = 20;
const LAST_USED_EVERY = 5 * 60_000;
const LINK_ID_RE = /^lnk_[a-z2-7]{12}$/;
/** The route of one link: the :id parameter matches link IDs only (LINK_ID_RE). */
const LINK = "/v1/links/:id{lnk_[a-z2-7]{12}}";

interface KeyRow {
  id: string;
  app_id: string;
  label: string | null;
  key_hash: string;
  allowed_hosts: string;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

type ApiEnv = {
  Bindings: Bindings;
  Variables: {
    cfg: Config;
    db: Db;
    now: number;
    actor: Actor & { type: "key" };
    app: AppRow;
    key: KeyRow;
    allow: AllowEntry[];
  };
};
type C = Context<ApiEnv>;

/** Throws unless the body is JSON of at most `max` bytes. */
async function readJson(c: C, max: number): Promise<unknown> {
  const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") throw new ApiError("unsupported_media_type");
  const buf = await readLimited(c.req.raw, max);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buf));
  } catch {
    throw new ApiError("invalid_request", "The body is not valid JSON");
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function onlyFields(body: Record<string, unknown>, allowed: string[]): void {
  const extra = Object.keys(body).find((k) => !allowed.includes(k));
  if (extra !== undefined) throw new ApiError("invalid_request", `Unknown field: ${extra.slice(0, 40)}`);
}

/** Parses an RFC 3339 timestamp, or null/undefined. */
function parseExpiry(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const t = typeof v === "string" ? parseTimestamp(v) : null;
  if (t === null) throw new ApiError("invalid_request", "expires_at must be an RFC 3339 timestamp, at most 9999-12-31T23:59:59Z, or null");
  return t;
}

function parseNote(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > 500) throw new ApiError("invalid_request", "note must be a string of at most 500 characters");
  return v;
}

/** A chosen slug, normalised, or null when none is given. */
function parseSlug(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const slug = typeof v === "string" ? normaliseSlug(v) : null;
  if (slug === null) throw new ApiError("invalid_request", "slug must be 1 to 64 characters from A-Z, a-z, 0-9 and -");
  return slug;
}

const URL_FIELDS = ["url", "ios_url", "android_url"] as const;
type UrlField = (typeof URL_FIELDS)[number];

/**
 * The destinations among `fields`, each null where the body clears it or leaves it out. The shape of
 * every one is checked before the host of any (spec §4, the order of checks).
 */
function parseDestinations(raw: Record<string, unknown>, fields: readonly UrlField[], cfg: Config, allow: AllowEntry[]): Record<UrlField, Destination | null> {
  const out: Record<UrlField, Destination | null> = { url: null, ios_url: null, android_url: null };
  const given = fields.filter((f) => f === "url" || (raw[f] !== undefined && raw[f] !== null));
  for (const field of given) {
    const dest = checkDestination(raw[field], cfg.ownHosts, null);
    if (!dest.ok) throw new ApiError("invalid_request", `${field} must be an absolute https URL with a DNS host name, at most 2,048 characters`);
    out[field] = dest.value;
  }
  for (const field of given) {
    if (checkDestination(raw[field], cfg.ownHosts, allow).ok) continue;
    throw field === "url" ? new ApiError("host_not_allowed") : new ApiError("host_not_allowed", `This key isn't allowed to link to the host of ${field}`);
  }
  return out;
}

/** Validates a create body: fields first, then the destination hosts. */
export function parseCreate(raw: unknown, cfg: Config, app: AppRow, allow: AllowEntry[]): CreateInput {
  if (!isObject(raw)) throw new ApiError("invalid_request", "The body must be a JSON object");
  onlyFields(raw, ["url", "ios_url", "android_url", "slug", "expires_at", "note", "sealed"]);
  const slug = parseSlug(raw.slug);
  const expiresAt = parseExpiry(raw.expires_at);
  const note = parseNote(raw.note);
  if (raw.sealed !== undefined && typeof raw.sealed !== "boolean") throw new ApiError("invalid_request", "sealed must be true or false");
  const sealed = raw.sealed === true;
  if (sealed && (slug === null || slug.length < SEALED_MIN_SLUG)) {
    throw new ApiError("invalid_request", `A sealed link needs a random slug of at least ${SEALED_MIN_SLUG} characters`);
  }
  const { url: dest, ios_url: ios, android_url: android } = parseDestinations(raw, URL_FIELDS, cfg, allow);
  if (dest === null) throw new ApiError("invalid_request", "url is required");
  return { dest, ios, android, kind: slug === null ? "generated" : "chosen", path: slug === null ? null : `${app.prefix}/${slug}`, expiresAt, note, sealed };
}

interface Rendered {
  status: number;
  body: unknown;
}

/** `reveal`: only the single create's own answer shows a sealed link's slug, short URL and destinations (spec §4). */
function renderCreate(outcome: CreateOutcome, cfg: Config, reveal: boolean): Rendered {
  switch (outcome.kind) {
    case "created":
      return { status: 201, body: linkView(outcome.row, cfg.shortHost, reveal) };
    case "existing":
      return { status: 200, body: linkView(outcome.row, cfg.shortHost, reveal) };
    case "conflict":
      return {
        status: 409,
        body: problemBody("slug_taken", undefined, outcome.row ? { link: linkView(outcome.row, cfg.shortHost) } : {}),
      };
    case "error":
      return { status: STATUS[outcome.code], body: problemBody(outcome.code, outcome.detail) };
  }
}

/** The stats of an app, or of one of its links, for the range and bots the query asks for. */
async function stats(c: C, linkId: string | null): Promise<Response> {
  const app = c.get("app");
  const parsed = parseRange(c.req.query("from") ?? null, c.req.query("to") ?? null, c.get("now"));
  if (!parsed.ok) throw new ApiError("invalid_request", parsed.error);
  const range = parsed.range;
  const bots = c.req.query("bots");
  if (bots !== undefined && bots !== "include") throw new ApiError("invalid_request", "bots may only be 'include'");
  if (app.analytics !== 1) return c.json({ analytics: false });
  const sql = c.env.VISITS_SQL;
  if (!sql) throw new ApiError("unavailable", "Stats are not configured for this installation");
  try {
    return c.json(await queryStats(sql, app.id, linkId, range, bots === "include"));
  } catch {
    throw new ApiError("unavailable");
  }
}

const NOT_ATTEMPTED = { status: 503, error: problemBody("unavailable", "Not attempted: send it again") };

/**
 * One item of a batch: its result, and `halt`, the result of every later item when this one
 * stops the batch. D1 failing or running out of queries stops it (the rest can be sent again),
 * and so does the key being revoked or its app suspended meanwhile: the rest would fail the same
 * way, and asking D1 again for each would only spend the request's queries.
 */
/**
 * A batch's links, created one after another from `from` on: each result decides whether the rest
 * go ahead, and two links of one batch may ask for the same slug, so they never run at once. Once
 * one halts the batch, every later link gets the answer that halted it.
 */
async function createInOrder(c: C, items: unknown[], from = 0): Promise<unknown[]> {
  if (from === items.length) return [];
  const one = await createOne(c, items[from]);
  if (one.halt !== null) return [one.result, ...items.slice(from + 1).map(() => one.halt)];
  return [one.result, ...(await createInOrder(c, items, from + 1))];
}

async function createOne(c: C, item: unknown): Promise<{ result: unknown; halt: unknown }> {
  let input: CreateInput;
  try {
    input = parseCreate(item, c.get("cfg"), c.get("app"), c.get("allow"));
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    return { result: { status: STATUS[e.code], error: problemBody(e.code, e.message) }, halt: null };
  }
  let outcome: CreateOutcome;
  try {
    outcome = await createLink(c.get("db"), c.get("actor"), c.get("app").id, input, c.get("now"));
  } catch (e) {
    if (!(e instanceof DbUnavailable)) throw e;
    // Earlier items stand; this one and the rest can be sent again.
    return { result: { status: 503, error: problemBody("unavailable", "D1 failed while creating this link: send it again") }, halt: NOT_ATTEMPTED };
  }
  const r = renderCreate(outcome, c.get("cfg"), false);
  const result = r.status < 300 ? { status: r.status, link: r.body } : { status: r.status, error: r.body };
  if (outcome.kind !== "error") return { result, halt: null };
  if (outcome.code === "unavailable") return { result, halt: NOT_ATTEMPTED };
  if (outcome.code === "unauthorized" || outcome.code === "app_suspended") return { result, halt: result };
  return { result, halt: null };
}

function json(status: number, body: unknown): Response {
  const ct = isObject(body) && "code" in body && "type" in body ? "application/problem+json" : "application/json";
  return new Response(JSON.stringify(body), { status, headers: { "content-type": ct } });
}

async function heavy(c: C): Promise<void> {
  const rl = c.env.RL_HEAVY;
  if (rl && !(await rl.limit({ key: c.get("key").id })).success) throw new ApiError("rate_limited");
}

async function ownLink(c: C, id: string): Promise<LinkRow> {
  if (!LINK_ID_RE.test(id)) throw new ApiError("not_found");
  const row = await c.get("db").first<LinkRow>("SELECT * FROM links WHERE id = ? AND app_id = ?", id, c.get("app").id);
  if (!row) throw new ApiError("not_found");
  return row;
}

/** Keys may change a link only if it isn't a root slug and its current host is allowed. */
function assertChangeable(c: C, row: LinkRow): void {
  if (row.kind === "root") throw new ApiError("forbidden", "Root slugs are managed by administrators");
  if (!urlAllowed(c.get("allow"), row.url)) throw new ApiError("forbidden");
}

/** A new destination for a phone, or null to clear it: a key may replace only one whose host it may link to. */
function replacing(c: C, current: string | null, next: Destination | null): Destination | null {
  if (current !== null && !urlAllowed(c.get("allow"), current)) throw new ApiError("forbidden", "This key isn't allowed to change that destination");
  return next;
}

/** Every phone destination of a link is one the key may replace. */
function assertAllReplaceable(c: C, row: LinkRow): void {
  for (const url of [row.ios_url, row.android_url]) replacing(c, url, null);
}

function changeError(code: ErrorCode, detail?: string): never {
  throw new ApiError(code, detail);
}

export function buildApi(deps: Deps): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>();

  api.onError((err) => {
    if (err instanceof ApiError) return problem(err.code, err.message, err.extra);
    if (err instanceof DbUnavailable) return problem("unavailable");
    return problem("internal");
  });
  api.notFound(() => problem("not_found"));

  const auth = defineMiddleware<ApiEnv>(async (c, next) => {
    const cfg = readConfig(c.env);
    const db = new Db(c.env.DB);
    const now = deps.now();
    c.set("cfg", cfg);
    c.set("db", db);
    c.set("now", now);

    const authz = c.req.header("authorization");
    const xkey = c.req.header("x-api-key");
    if (authz !== undefined && xkey !== undefined) throw new ApiError("invalid_request", "Send the key in one header only");
    let key: string | null = null;
    if (authz !== undefined) key = /^Bearer\s+(\S+)\s*$/i.exec(authz)?.[1] ?? null;
    else if (xkey !== undefined) key = xkey.trim() || null;
    if (key === null) throw new ApiError("unauthorized");

    const id = parseKeyId(key);
    const row = id
      ? await db.first<KeyRow & { name: string; prefix: string; analytics: number; suspended_at: number | null; app_deleted_at: number | null; app_created_at: number; app_created_by: string }>(
          `SELECT k.id, k.app_id, k.label, k.key_hash, k.allowed_hosts, k.created_at, k.revoked_at, k.last_used_at,
                  a.name, a.prefix, a.analytics, a.suspended_at, a.deleted_at AS app_deleted_at, a.created_at AS app_created_at, a.created_by AS app_created_by
             FROM api_keys k JOIN apps a ON a.id = k.app_id WHERE k.id = ?`,
          id,
        )
      : null;
    const matches = await keyMatches(key, row?.key_hash ?? null);
    if (!row || !matches || row.revoked_at !== null) throw new ApiError("unauthorized");
    if (row.suspended_at !== null) throw new ApiError("app_suspended");
    if (c.env.RL_KEY && !(await c.env.RL_KEY.limit({ key: row.id })).success) throw new ApiError("rate_limited");

    c.set("key", row);
    c.set("app", { id: row.app_id, name: row.name, prefix: row.prefix, analytics: row.analytics, suspended_at: row.suspended_at, deleted_at: row.app_deleted_at, created_at: row.app_created_at, created_by: row.app_created_by });
    c.set("actor", { type: "key", keyId: row.id, appId: row.app_id });
    c.set("allow", loadAllowList(row.allowed_hosts, cfg.ownHosts));

    if (row.last_used_at === null || now - row.last_used_at > LAST_USED_EVERY) {
      // Through the request's Db, so that it counts against the request's queries.
      c.executionCtx.waitUntil(db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", now, row.id).catch(() => undefined));
    }
    await next();
  });

  api.use("/v1/*", auth);

  api.get("/v1/me", (c) => {
    const app = c.get("app");
    const key = c.get("key");
    return c.json({
      app: { id: app.id, name: app.name, prefix: app.prefix, analytics: app.analytics === 1 },
      key: { id: key.id, label: key.label, allowed_hosts: c.get("allow").map(formatAllowEntry), created_at: new Date(key.created_at).toISOString() },
      version: VERSION,
    });
  });

  api.post("/v1/links", async (c) => {
    const input = parseCreate(await readJson(c, BODY_LIMIT), c.get("cfg"), c.get("app"), c.get("allow"));
    const outcome = await createLink(c.get("db"), c.get("actor"), c.get("app").id, input, c.get("now"));
    // Through problem(), which adds WWW-Authenticate to a 401 and Retry-After to a 503.
    if (outcome.kind === "error") return problem(outcome.code, outcome.detail);
    const r = renderCreate(outcome, c.get("cfg"), true);
    return json(r.status, r.body);
  });

  api.post("/v1/links/batch", async (c) => {
    await heavy(c);
    const body = await readJson(c, BATCH_BODY_LIMIT);
    if (!isObject(body) || !Array.isArray(body.links)) throw new ApiError("invalid_request", "The body must be { \"links\": [ … ] }");
    onlyFields(body, ["links"]);
    if (body.links.length < 1 || body.links.length > BATCH_MAX) throw new ApiError("invalid_request", `A batch has 1 to ${BATCH_MAX} links`);

    return c.json({ results: await createInOrder(c, body.links) });
  });

  api.get("/v1/links", async (c) => {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ApiError("invalid_request", "limit must be an integer from 1 to 200");
    const originRaw = c.req.query("origin");
    const origin = originRaw === undefined ? null : parseOrigin(originRaw);
    if (originRaw !== undefined && origin === null) throw new ApiError("invalid_request", "origin must be a bare origin such as https://example.com");
    const page = await listLinks(c.get("db"), c.get("app").id, { limit, cursor: c.req.query("cursor") ?? null, origin });
    if (!page) throw new ApiError("invalid_request", "cursor is not valid");
    const host = c.get("cfg").shortHost;
    return c.json({ links: page.rows.map((r) => linkView(r, host)), next_cursor: page.next });
  });

  api.get("/v1/links/by-slug/:slug", async (c) => {
    const slug = normaliseSlug(c.req.param("slug"));
    if (slug === null) throw new ApiError("invalid_request", "slug must be 1 to 64 characters from A-Z, a-z, 0-9 and -");
    const app = c.get("app");
    const row = await c.get("db").first<LinkRow>("SELECT * FROM links WHERE path = ? AND app_id = ?", `${app.prefix}/${slug}`, app.id);
    if (!row) throw new ApiError("not_found");
    return c.json(linkView(row, c.get("cfg").shortHost));
  });

  api.get(`${LINK}/stats`, async (c) => {
    await heavy(c);
    const row = await ownLink(c, c.req.param("id"));
    return stats(c, row.id);
  });

  api.get(LINK, async (c) => c.json(linkView(await ownLink(c, c.req.param("id")), c.get("cfg").shortHost)));

  api.patch(LINK, async (c) => {
    // The body is checked before the handler looks anything up (spec.md, the order of checks).
    const body = await readJson(c, BODY_LIMIT);
    const row = await ownLink(c, c.req.param("id"));
    if (!isObject(body)) throw new ApiError("invalid_request", "The body must be a JSON object");
    onlyFields(body, ["url", "ios_url", "android_url", "expires_at", "note"]);
    assertChangeable(c, row);
    const changes: Parameters<typeof updateLink>[3] = {};
    if (body.expires_at !== undefined) changes.expiresAt = parseExpiry(body.expires_at);
    if (body.note !== undefined) changes.note = parseNote(body.note);
    const sent = URL_FIELDS.filter((f) => body[f] !== undefined);
    const dests = parseDestinations(body, sent, c.get("cfg"), c.get("allow"));
    if (dests.url !== null) changes.dest = dests.url;
    if (sent.includes("ios_url")) changes.ios = replacing(c, row.ios_url, dests.ios_url);
    if (sent.includes("android_url")) changes.android = replacing(c, row.android_url, dests.android_url);
    // An expiry ends every destination, as a delete does, so a new one needs the same permission.
    if (changes.expiresAt !== undefined && changes.expiresAt !== row.expires_at) assertAllReplaceable(c, row);
    const out = await updateLink(c.get("db"), c.get("actor"), row, changes, c.get("now"));
    if (out.kind === "error") changeError(out.code, out.detail);
    if (out.kind === "deleted") changeError("internal");
    return c.json(linkView(out.row, c.get("cfg").shortHost));
  });

  api.delete(LINK, async (c) => {
    const row = await ownLink(c, c.req.param("id"));
    assertChangeable(c, row);
    // A delete takes every destination away, so each must be one the key may change.
    assertAllReplaceable(c, row);
    const out = await deleteLink(c.get("db"), c.get("actor"), row, c.get("now"));
    if (out.kind === "error") changeError(out.code, out.detail);
    return c.body(null, 204);
  });

  api.post("/v1/links/rewrite-origin", async (c) => {
    await heavy(c);
    const body = await readJson(c, BODY_LIMIT);
    if (!isObject(body)) throw new ApiError("invalid_request", "The body must be a JSON object");
    onlyFields(body, ["from", "to", "after"]);
    const from = parseOrigin(body.from);
    const to = parseOrigin(body.to);
    if (from === null || to === null) throw new ApiError("invalid_request", "from and to must be bare origins such as https://example.com");
    if (from === to) throw new ApiError("invalid_request", "from and to must be different origins");
    const after = body.after ?? "";
    if (typeof after !== "string" || (after !== "" && !LINK_ID_RE.test(after))) throw new ApiError("invalid_request", "after must be a link ID or null");
    const allow = c.get("allow");
    if (!urlAllowed(allow, `${from}/`)) throw new ApiError("host_not_allowed", "This key isn't allowed to change links on the from origin");
    const toCheck = checkDestination(`${to}/`, c.get("cfg").ownHosts, allow);
    if (!toCheck.ok) throw toCheck.reason === "host_not_allowed" ? new ApiError("host_not_allowed") : new ApiError("invalid_request", "to is not an acceptable origin");
    const out = await rewriteOrigin(c.get("db"), c.get("actor"), c.get("app").id, from, to, after, c.get("now"));
    if ("error" in out) throw new ApiError(out.error);
    return c.json(out);
  });

  api.get("/v1/stats", async (c) => {
    await heavy(c);
    return stats(c, null);
  });

  // The :id routes match link IDs only, so that a fixed path such as /v1/links/batch is never
  // taken for an ID: an unsupported method on it gets 405 here, not 404.
  const methodNotAllowed = (allow: string) => () => problem("method_not_allowed", undefined, undefined, { allow });
  api.all("/v1/me", methodNotAllowed("GET"));
  api.all("/v1/links", methodNotAllowed("GET, POST"));
  api.all("/v1/links/batch", methodNotAllowed("POST"));
  api.all("/v1/links/rewrite-origin", methodNotAllowed("POST"));
  api.all("/v1/links/by-slug/:slug", methodNotAllowed("GET"));
  api.all(`${LINK}/stats`, methodNotAllowed("GET"));
  api.all(LINK, methodNotAllowed("GET, PATCH, DELETE"));
  api.all("/v1/stats", methodNotAllowed("GET"));

  return api;
}
