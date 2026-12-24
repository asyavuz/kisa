// Shared test harness: a fake clock, fake rate limiters, a recording
// Analytics Engine dataset, D1 seams, Access tokens and seed data.

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createApp, createKey, type Session } from "../src/core/admin";
import { Db } from "../src/core/db";
import type { AppRow } from "../src/core/types";
import type { Deps } from "../src/deps";
import type { Bindings } from "../src/env";
import { createHandler } from "../src/index";
import { resetAccessCaches } from "../src/admin/access";

export const SHORT = "s.example.test";
export const ALIAS = "old.example.test";
export const API = "api.example.test";
export const ADMIN = "admin.example.test";
export const TEAM = "team.cloudflareaccess.com";
export const AUD = "aud-1234";
export const IDP = "idp-google";
export const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

export interface Limiter extends RateLimit {
  calls: number;
  allow: boolean;
}

export function limiter(): Limiter {
  const l = {
    calls: 0,
    allow: true,
    async limit() {
      l.calls++;
      return { success: l.allow };
    },
  };
  return l;
}

export interface Recorder extends AnalyticsEngineDataset {
  points: AnalyticsEngineDataPoint[];
}

export function recorder(): Recorder {
  const r = {
    points: [] as AnalyticsEngineDataPoint[],
    writeDataPoint(p?: AnalyticsEngineDataPoint) {
      if (p) r.points.push(p);
    },
  };
  return r;
}

/** A D1 database that runs `before` ahead of every batch, to simulate a concurrent change. */
export function hookedD1(real: D1Database, before: () => Promise<void>): D1Database {
  let armed = true;
  const hooked = {
    prepare: (sql: string) => real.prepare(sql),
    batch: async <T>(stmts: D1PreparedStatement[]) => {
      if (armed) {
        armed = false;
        await before();
      }
      return real.batch<T>(stmts);
    },
    exec: (sql: string) => real.exec(sql),
  };
  return hooked as unknown as D1Database;
}

/** A D1 database that is down. */
export const brokenD1 = {
  prepare() {
    throw new Error("D1 is down");
  },
  batch() {
    return Promise.reject(new Error("D1 is down"));
  },
} as unknown as D1Database;

// --- Access ---------------------------------------------------------------

export interface AccessKeys {
  kid: string;
  privateKey: CryptoKey;
  jwk: JsonWebKey;
}

export async function accessKeys(kid = "kid-1"): Promise<AccessKeys> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { kid, privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256" } as JsonWebKey };
}

function b64url(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/={1,2}$/, "");
}

export async function signJwt(keys: AccessKeys, claims: Record<string, unknown>, header: Record<string, unknown> = {}): Promise<string> {
  const h = b64url(JSON.stringify({ alg: "RS256", kid: keys.kid, typ: "JWT", ...header }));
  const p = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}

export function claims(email: string, now: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const s = Math.floor(now / 1000);
  return { aud: [AUD], email, exp: s + 3600, iat: s, nbf: s, iss: `https://${TEAM}`, type: "app", sub: "user-1", ...extra };
}

// --- Harness --------------------------------------------------------------

export interface Harness {
  env: Bindings;
  clock: { now: number };
  rlKey: Limiter;
  rlHeavy: Limiter;
  visits: Recorder;
  keys: AccessKeys;
  certFetches: number;
  /** What ctx.access returns; null removes ctx.access. */
  identity: { idp?: { id: string }; email?: string } | null;
  handler: ExportedHandler<Bindings>;
  db(): Db;
}

export async function harness(overrides: Partial<Bindings> = {}): Promise<Harness> {
  resetAccessCaches();
  const keys = await accessKeys();
  const h: Harness = {
    env: {} as Bindings,
    clock: { now: T0 },
    rlKey: limiter(),
    rlHeavy: limiter(),
    visits: recorder(),
    keys,
    certFetches: 0,
    identity: { idp: { id: IDP } },
    handler: undefined as unknown as ExportedHandler<Bindings>,
    db: () => new Db(h.env.DB),
  };
  h.env = {
    DB: env.DB,
    VISITS: h.visits,
    RL_KEY: h.rlKey,
    RL_HEAVY: h.rlHeavy,
    SHORT_HOST: SHORT,
    SHORT_HOST_ALIASES: ALIAS,
    API_HOST: API,
    ADMIN_HOST: ADMIN,
    ADMIN_EMAILS: "owner@example.com",
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ACCESS_IDPS: `${IDP},idp-github`,
    HOME_URL: "",
    NOT_FOUND_URL: "",
    DEV_ADMIN_EMAIL: "",
    ...overrides,
  };
  const deps: Deps = {
    now: () => h.clock.now,
    fetch: async (input) => {
      const url = urlOf(input);
      if (url !== `https://${TEAM}/cdn-cgi/access/certs`) return new Response("no", { status: 404 });
      h.certFetches++;
      return Response.json({ keys: [h.keys.jwk] });
    },
  };
  h.handler = createHandler(deps);
  return h;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

export interface CallOptions {
  headers?: Record<string, string>;
  json?: unknown;
  /** A string, or a stream for a body of unknown length. */
  body?: string | ReadableStream<Uint8Array>;
  env?: Partial<Bindings>;
}

export async function call(h: Harness, method: string, url: string, opts: CallOptions = {}): Promise<Response> {
  const headers = new Headers(opts.headers);
  let body: string | ReadableStream<Uint8Array> | undefined = opts.body;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  const ctx = createExecutionContext();
  if (h.identity !== null) {
    const identity = h.identity;
    Object.assign(ctx, { access: { aud: AUD, getIdentity: async () => identity } });
  }
  const req = new Request(url, { method, headers, body, redirect: "manual" });
  const res = await h.handler.fetch!(req as Request<unknown, IncomingRequestCfProperties>, { ...h.env, ...opts.env }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/** An API call with a key. */
export function api(h: Harness, key: string, method: string, path: string, json?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return call(h, method, `https://${API}${path}`, { headers: { authorization: `Bearer ${key}`, ...headers }, json });
}

/** An admin panel call with a valid Access token for `email`. */
export async function admin(
  h: Harness,
  email: string,
  method: string,
  path: string,
  opts: { json?: unknown; headers?: Record<string, string>; token?: string } = {},
): Promise<Response> {
  const token = opts.token ?? (await signJwt(h.keys, claims(email, h.clock.now)));
  return call(h, method, `https://${ADMIN}${path}`, {
    headers: { "cf-access-jwt-assertion": token, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", ...opts.headers },
    json: opts.json,
  });
}

// --- Data -----------------------------------------------------------------

export async function resetDb(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM audit_log"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM paths WHERE kind <> 'reserved'"),
    env.DB.prepare("DELETE FROM api_keys"),
    env.DB.prepare("DELETE FROM mobile_apps"),
    env.DB.prepare("DELETE FROM app_icons"),
    env.DB.prepare("DELETE FROM apps"),
    env.DB.prepare("DELETE FROM admin_identities"),
    env.DB.prepare("DELETE FROM admins"),
  ]);
}

export async function addOwner(email = "owner@example.com", id = "adm_owner0000000", role: "owner" | "admin" = "owner"): Promise<Session> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO admins (id, name, role, created_at, created_by) VALUES (?, ?, ?, ?, NULL)").bind(id, email, role, T0),
    env.DB.prepare("INSERT INTO admin_identities (email, admin_id, added_at, added_by) VALUES (?, ?, ?, NULL)").bind(email, id, T0),
  ]);
  return {
    admin: { id, name: email, role, created_at: T0, created_by: null, disabled_at: null },
    email,
    actor: { type: "admin", adminId: id, email },
  };
}

export interface Seed {
  owner: Session;
  appA: AppRow;
  appB: AppRow;
  keyA: string;
  keyAId: string;
  keyB: string;
}

/** Two apps: alpha (prefix 'a', analytics on) and beta (prefix 'b', analytics off), one key each. */
export async function seed(h: Harness): Promise<Seed> {
  const existing = await env.DB.prepare("SELECT id FROM admins WHERE id = 'adm_owner0000000'").first();
  const owner = existing
    ? { admin: { id: "adm_owner0000000", name: "owner@example.com", role: "owner" as const, created_at: T0, created_by: null, disabled_at: null }, email: "owner@example.com", actor: { type: "admin" as const, adminId: "adm_owner0000000", email: "owner@example.com" } }
    : await addOwner();
  const db = h.db();
  const appA = await createApp(db, owner, { id: "alpha", name: "Alpha", prefix: "a", analytics: true }, T0);
  const appB = await createApp(db, owner, { id: "beta", name: "Beta", prefix: "b", analytics: false }, T0);
  const a = await createKey(db, owner, "alpha", "alpha key", ["example.com", "*.example.org", "http://plain.example.net"], T0);
  const b = await createKey(db, owner, "beta", "beta key", ["example.com", "example.net"], T0);
  return { owner, appA, appB, keyA: a.key, keyAId: a.id, keyB: b.key };
}

export async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json());
}

// --- Cost ---------------------------------------------------------------------

/** A D1 wrapper that adds up meta.rows_read for every statement and batch. */
export function meteredD1(real: D1Database, meter: { rowsRead: number }): D1Database {
  const realOf = new WeakMap<object, D1PreparedStatement>();
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
      async all<T>() {
        const r = await stmt.all<T>();
        meter.rowsRead += r.meta.rows_read ?? 0;
        return r;
      },
      async run<T>() {
        const r = await stmt.run<T>();
        meter.rowsRead += r.meta.rows_read ?? 0;
        return r;
      },
      async first<T>(column?: string) {
        const r = await stmt.all();
        meter.rowsRead += r.meta.rows_read ?? 0;
        const row = r.results[0] ?? null;
        return (column !== undefined && row ? row[column] : row) as T;
      },
    };
    realOf.set(w, stmt);
    return w as unknown as D1PreparedStatement;
  };
  return {
    prepare: (sql: string) => wrap(real.prepare(sql)),
    batch: async <T>(stmts: D1PreparedStatement[]) => {
      const rs = await real.batch<T>(stmts.map((x) => realOf.get(x) ?? x));
      for (const r of rs) meter.rowsRead += r.meta.rows_read ?? 0;
      return rs;
    },
    exec: (sql: string) => real.exec(sql),
  } as unknown as D1Database;
}

/** Inserts `n` chosen links for app alpha on https://example.com, straight into D1. */
export async function bulkLinks(n: number): Promise<void> {
  const digitsToLetters = "replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(printf('%012d', i),'0','a'),'1','b'),'2','c'),'3','d'),'4','e'),'5','f'),'6','g'),'7','h'),'8','i'),'9','j')";
  const series = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`;
  await env.DB.batch([
    env.DB.prepare(`${series} INSERT INTO paths (path, kind, app_id) SELECT 'a/bulk' || i, 'chosen', 'alpha' FROM n`),
    env.DB.prepare(
      `${series} INSERT INTO links (id, path, app_id, kind, sealed, url, origin, expires_at, note, version, created_by, updated_by, created_at, updated_at)
       SELECT 'lnk_' || ${digitsToLetters}, 'a/bulk' || i, 'alpha', 'chosen', 0, 'https://example.com/bulk/' || i, 'https://example.com', NULL, NULL, 1, 'key:x', 'key:x', ?, ? FROM n`,
    ).bind(T0, T0),
  ]);
}
