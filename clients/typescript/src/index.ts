// A client for the Kısa v1 app API.
//
// The contract is openapi/kisa-v1.yaml and the semantics are in
// docs/decisions.md §3–5. Field names are snake_case, exactly as on the wire.

/** This client's version, sent in the default User-Agent. */
export const VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// Schemas (components.schemas in the OpenAPI document)
// ---------------------------------------------------------------------------

// Link IDs are `lnk_` and 12 lower-case base32 characters, such as `lnk_a2b3c4d5e6f7`.
// Times are RFC 3339 date-times, such as `2026-12-13T18:04:05.123Z`. An origin is a scheme and
// host (and port), such as `https://example.com`.

export type LinkKind = "generated" | "chosen" | "root";

/** The body of `POST /v1/links` (schema `CreateLink`). */
export interface CreateLinkInput {
  /** An absolute http or https URL on one of the key's allowed hosts. At most 2,048 characters. */
  url: string;
  /** Where iPhone visitors go instead of `url`, such as an app store. Its host must be allowed too. */
  ios_url?: string | null;
  /** Where Android visitors go instead of `url`. Its host must be allowed too. */
  android_url?: string | null;
  /**
   * A chosen slug, placed under the app's prefix: 1 to 64 characters from `A-Z`, `a-z`, `0-9`
   * and `-`, stored in lower case. Omit (or null) for a generated slug.
   */
  slug?: string | null;
  /** When the link stops working (RFC 3339), at least 60 seconds from now. Omit (or null) for never. */
  expires_at?: string | null;
  /** At most 500 characters. */
  note?: string | null;
  /** Hide the slug, short URL and destinations from every later response. Needs a random slug of at least 26 characters. */
  sealed?: boolean;
}

/** The spec's name for {@link CreateLinkInput}. */
export type CreateLink = CreateLinkInput;

/** The body of `PATCH /v1/links/{id}` (schema `UpdateLink`). Only the fields present change. */
export interface UpdateLinkInput {
  url?: string;
  /** `null` clears it, so that iPhone visitors go to `url`. */
  ios_url?: string | null;
  /** `null` clears it, so that Android visitors go to `url`. */
  android_url?: string | null;
  /** An RFC 3339 date-time; `null` clears the expiry. */
  expires_at?: string | null;
  /** `null` clears the note. */
  note?: string | null;
}

/** The spec's name for {@link UpdateLinkInput}. */
export type UpdateLink = UpdateLinkInput;

export interface Link {
  /** `lnk_` and 12 lower-case base32 characters. */
  id: string;
  kind: LinkKind;
  sealed: boolean;
  /** Null for a sealed link, except in the response to its create call. */
  slug: string | null;
  /** Null for a sealed link, except in the response to its create call. */
  short_url: string | null;
  /** Null for a sealed link, except in the response to its create call. */
  url: string | null;
  /** Where iPhone visitors go instead of `url`; null if nowhere else, and for a sealed link as `url` is. */
  ios_url: string | null;
  /** Where Android visitors go instead of `url`; null if nowhere else, and for a sealed link as `url` is. */
  android_url: string | null;
  /** The scheme and host (and port) of `url`, such as `https://example.com`. */
  origin: string;
  /** RFC 3339 date-times, as are `created_at` and `updated_at`. */
  expires_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface LinkPage {
  links: Link[];
  /** Pass to the next `listLinks` call; null on the last page. */
  next_cursor: string | null;
}

/** One item of a batch create that succeeded: 201 created, 200 already existed. */
export interface BatchSuccess {
  status: 200 | 201;
  link: Link;
}

/** One item of a batch create that failed. */
export interface BatchFailure {
  status: number;
  /** For `slug_taken`, `link` is the existing link when the slug belongs to the same app. */
  error: Problem & { link?: Link };
}

export type BatchResult = BatchSuccess | BatchFailure;

export interface RewriteSkip {
  id: string;
  reason: "url_taken" | "too_long";
}

export interface RewriteResult {
  updated: number;
  skipped: RewriteSkip[];
  /** Pass as `after` to the next call; null when there are no more links. */
  next: string | null;
}

export interface Me {
  app: {
    id: string;
    name: string;
    /** Chosen slugs live at `/<prefix>/<slug>` on the short host. */
    prefix: string;
    analytics: boolean;
  };
  key: {
    id: string;
    label: string | null;
    allowed_hosts: string[];
    created_at: string;
  };
  /** The release of Kısa that answered, such as `0.1.0`. */
  version: string;
}

export interface Bucket {
  value: string;
  visits: number;
}

/**
 * Visit counts. Counts are estimates from sampled data; country, referrer,
 * device and browser come from the visitor and are unverified.
 */
export interface Stats {
  analytics: true;
  /** First day, inclusive (`YYYY-MM-DD`, UTC). */
  from: string;
  /** Last day, inclusive (`YYYY-MM-DD`, UTC). */
  to: string;
  visits: number;
  daily: { date: string; visits: number }[];
  countries: Bucket[];
  referrers: Bucket[];
  devices: Bucket[];
  browsers: Bucket[];
}

/** The answer to a stats call when the app doesn't record visits. */
export interface StatsOff {
  analytics: false;
}

export type ErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "forbidden"
  | "host_not_allowed"
  | "app_suspended"
  | "not_found"
  | "method_not_allowed"
  | "slug_taken"
  | "url_taken"
  | "edit_conflict"
  | "payload_too_large"
  | "unsupported_media_type"
  | "rate_limited"
  | "internal"
  | "unavailable";

/** An RFC 9457 problem document, as the API sends it. */
export interface Problem {
  type: "about:blank";
  status: number;
  title: string;
  code: ErrorCode;
  detail: string;
}

export interface SlugTakenProblem extends Problem {
  /** Present when the slug belongs to the same app (the limited view if it is sealed). */
  link?: Link;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The API's error codes, plus three of the client's own: `network` (no
 * response), `timeout` (no complete response in time) and `invalid_response`
 * (a response that isn't what the API sends, such as an HTML error page).
 */
export type KisaErrorCode = ErrorCode | "network" | "timeout" | "invalid_response";

export interface KisaErrorInit {
  status: number;
  code: KisaErrorCode;
  title: string;
  detail: string;
  retryAfter?: number | null;
  link?: Link | null;
  problem?: Problem | null;
}

/** Every failed call rejects with a KisaError. The message is `${status} ${code}: ${detail}`. */
export class KisaError extends Error {
  override readonly name = "KisaError";
  /** The HTTP status, or 0 when there was no response. */
  readonly status: number;
  readonly code: KisaErrorCode;
  readonly title: string;
  readonly detail: string;
  /** Seconds to wait, from `Retry-After` (sent with 429 and 503); otherwise null. */
  readonly retryAfter: number | null;
  /** The existing link in a `slug_taken` problem, when the API includes it. */
  readonly link: Link | null;
  /** The problem document as received, including any extra members; null when there was none. */
  readonly problem: Problem | null;

  constructor(init: KisaErrorInit) {
    super(`${init.status} ${init.code}: ${init.detail}`);
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.retryAfter = init.retryAfter ?? null;
    this.link = init.link ?? null;
    this.problem = init.problem ?? null;
  }
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface KisaClientOptions {
  /**
   * The installation's API origin, such as `https://api.short.example`,
   * without `/v1`. Must be https, except for localhost, 127.0.0.1 and
   * `*.localhost`.
   */
  baseUrl: string;
  /** An app key: `kisa_` + 12 base32 characters + `_` + 43 base62 characters. */
  apiKey: string;
  /** A fetch implementation; defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Per-request timeout in milliseconds, including reading the body. Default 10,000. */
  timeoutMs?: number;
  /** Replaces the default User-Agent, `kisa-client/<version>`. */
  userAgent?: string;
}

export interface ListLinksParams {
  /** 1 to 200; the API's default is 50. */
  limit?: number;
  /** `next_cursor` from the previous page. */
  cursor?: string | null;
  /** Only links whose destination has this origin, such as `https://example.com`. */
  origin?: string;
}

export interface StatsParams {
  /** First day, inclusive (`YYYY-MM-DD`, UTC). Defaults to 29 days before `to`; at most 89 days ago. */
  from?: string;
  /** Last day, inclusive (`YYYY-MM-DD`, UTC). Defaults to today. */
  to?: string;
  /** Count bots too. They are left out by default. */
  includeBots?: boolean;
}

export interface RewriteOriginParams {
  from: string;
  to: string;
  /** `next` from the previous call. */
  after?: string | null;
}

const KEY_RE = /^kisa_[a-z2-7]{12}_[0-9A-Za-z]{43}$/;
/** Where the secret starts in a key: after `kisa_`, the 12-character key ID and `_`. */
const SECRET_START = 18;
const DEFAULT_TIMEOUT_MS = 10_000;
/** The longest delay a timer accepts. */
const MAX_TIMEOUT_MS = 2_147_483_647;
const REDACTED = "[redacted]";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

interface Call {
  method: Method;
  path: string;
  query?: Record<string, string | number | null | undefined>;
  body?: unknown;
  /** The success statuses the API answers this call with; any other 2xx is not the API's answer. Default 200. */
  expect?: readonly number[];
}

interface Reply {
  status: number;
  text: string;
}

export class KisaClient {
  /** The API origin (and any path), without a trailing slash. */
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;
  readonly #userAgent: string;

  constructor(options: KisaClientOptions) {
    if (!isObject(options)) throw new TypeError("KisaClient needs an options object");
    this.baseUrl = normaliseBaseUrl(options.baseUrl);

    if (typeof options.apiKey !== "string" || !KEY_RE.test(options.apiKey)) {
      // Never echo the value: it may be a real key with a typo or stray whitespace.
      throw new TypeError("apiKey is not a Kısa app key (kisa_ + 12 base32 + _ + 43 base62 characters); check for stray whitespace");
    }
    this.#apiKey = options.apiKey;

    const custom = options.fetch;
    if (custom !== undefined && typeof custom !== "function") throw new TypeError("fetch must be a function");
    // Called as a plain function: some fetch implementations refuse another `this`.
    this.#fetch = custom ?? ((input, init) => globalThis.fetch(input, init));

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new TypeError(`timeoutMs must be a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}`);
    }
    this.#timeoutMs = timeoutMs;

    const userAgent = options.userAgent ?? `kisa-client/${VERSION}`;
    if (typeof userAgent !== "string" || userAgent.trim() === "" || !/^[\x20-\x7e]+$/.test(userAgent)) {
      throw new TypeError("userAgent must be printable ASCII, not blank and without line breaks");
    }
    this.#userAgent = userAgent;
  }

  /** The calling key and its app. */
  async me(): Promise<Me> {
    const reply = await this.#send({ method: "GET", path: "/v1/me" });
    return this.#json(reply, isMe, "a Me object");
  }

  /**
   * Creates a link, or returns the one that already matches. `created` is
   * true for a new link (201) and false for an existing one (200). For a
   * sealed link, this is the only answer that shows its slug, short URL and URL.
   */
  async createLink(input: CreateLinkInput): Promise<{ link: Link; created: boolean }> {
    if (!isObject(input)) throw new TypeError("input must be an object");
    const reply = await this.#send({ method: "POST", path: "/v1/links", body: input, expect: [200, 201] });
    return { link: withDevices(this.#json(reply, isLink, "a link")), created: reply.status === 201 };
  }

  /**
   * Creates 1 to 20 links in one request. Each item has its own result, in order.
   * Sealed links come back in the limited view (slug, short URL and URL null).
   * A result with status 503 wasn't completed: send it, and any later items, again
   * (see the README for the one rare exception).
   */
  async createLinks(inputs: CreateLinkInput[]): Promise<BatchResult[]> {
    if (!Array.isArray(inputs)) throw new TypeError("inputs must be an array");
    const reply = await this.#send({ method: "POST", path: "/v1/links/batch", body: { links: inputs } });
    return this.#json(reply, isBatch, "batch results").results.map(batchWithDevices);
  }

  /** One page of the app's links, newest first. */
  async listLinks(params: ListLinksParams = {}): Promise<LinkPage> {
    const reply = await this.#send({
      method: "GET",
      path: "/v1/links",
      query: { limit: params.limit, cursor: params.cursor, origin: params.origin },
    });
    const page = this.#json(reply, isLinkPage, "a page of links");
    return { ...page, links: page.links.map(withDevices) };
  }

  /** Every link of the app, newest first, fetching pages as it goes. */
  async *links(params: Omit<ListLinksParams, "cursor"> = {}): AsyncIterable<Link> {
    let cursor: string | null = null;
    for (;;) {
      const page = await this.listLinks({ limit: params.limit, origin: params.origin, cursor });
      yield* page.links;
      if (page.next_cursor === null) return;
      if (page.next_cursor === cursor) throw this.#loop("cursor");
      cursor = page.next_cursor;
    }
  }

  /** One of the app's links. A sealed link's slug, short URL and URL are null. */
  async getLink(id: string): Promise<Link> {
    const reply = await this.#send({ method: "GET", path: `/v1/links/${segment("id", id)}` });
    return withDevices(this.#json(reply, isLink, "a link"));
  }

  /** One of the app's chosen-slug links, by its slug without the prefix (case-insensitive). */
  async getLinkBySlug(slug: string): Promise<Link> {
    const reply = await this.#send({ method: "GET", path: `/v1/links/by-slug/${segment("slug", slug)}` });
    return withDevices(this.#json(reply, isLink, "a link"));
  }

  /** Changes a link. Only the keys present are sent; `null` clears any but `url`. */
  async updateLink(id: string, changes: UpdateLinkInput): Promise<Link> {
    const path = `/v1/links/${segment("id", id)}`;
    if (!isObject(changes)) throw new TypeError("changes must be an object");
    const reply = await this.#send({ method: "PATCH", path, body: changes });
    return withDevices(this.#json(reply, isLink, "a link"));
  }

  /** Deletes a link. It stops redirecting at once. */
  async deleteLink(id: string): Promise<void> {
    await this.#send({ method: "DELETE", path: `/v1/links/${segment("id", id)}`, expect: [204] });
  }

  /** Moves up to 200 links from one origin to another. Call again with `after: next` until `next` is null. */
  async rewriteOrigin(params: RewriteOriginParams): Promise<RewriteResult> {
    if (!isObject(params)) throw new TypeError("params must be an object");
    const reply = await this.#send({
      method: "POST",
      path: "/v1/links/rewrite-origin",
      body: { from: params.from, to: params.to, after: params.after },
    });
    return this.#json(reply, isRewriteResult, "a rewrite result");
  }

  /**
   * Calls rewriteOrigin until `next` is null, and adds up the results. If a
   * call fails part-way, calling this again is safe: links already moved no
   * longer match `from`.
   */
  async rewriteOriginAll(params: { from: string; to: string }): Promise<{ updated: number; skipped: RewriteResult["skipped"] }> {
    if (!isObject(params)) throw new TypeError("params must be an object");
    let after: string | null = null;
    let updated = 0;
    const skipped: RewriteSkip[] = [];
    for (;;) {
      const page = await this.rewriteOrigin({ from: params.from, to: params.to, after });
      updated += page.updated;
      skipped.push(...page.skipped);
      if (page.next === null) return { updated, skipped };
      if (page.next === after) throw this.#loop("next");
      after = page.next;
    }
  }

  /** Visits to all of the app's links, or `{ analytics: false }` when the app doesn't record visits. */
  async stats(params: StatsParams = {}): Promise<Stats | StatsOff> {
    return await this.#stats("/v1/stats", params);
  }

  /** Visits to one link, or `{ analytics: false }` when the app doesn't record visits. */
  async linkStats(id: string, params: StatsParams = {}): Promise<Stats | StatsOff> {
    return await this.#stats(`/v1/links/${segment("id", id)}/stats`, params);
  }

  async #stats(path: string, params: StatsParams): Promise<Stats | StatsOff> {
    const reply = await this.#send({
      method: "GET",
      path,
      query: { from: params.from, to: params.to, bots: params.includeBots === true ? "include" : undefined },
    });
    return this.#json(reply, isStats, "stats");
  }

  /** Sends one request, with no retries. Resolves only for a 2xx response. */
  async #send(call: Call): Promise<Reply> {
    const headers: Record<string, string> = {
      accept: "application/json, application/problem+json",
      authorization: `Bearer ${this.#apiKey}`,
      "user-agent": this.#userAgent,
    };
    let body: string | undefined;
    if (call.body !== undefined) {
      body = JSON.stringify(call.body);
      headers["content-type"] = "application/json";
    }
    const signal = AbortSignal.timeout(this.#timeoutMs);

    let res: Response;
    let text: string;
    try {
      // The API never redirects. Not following one keeps the key and body
      // from going anywhere unexpected.
      res = await this.#fetch(this.baseUrl + call.path + queryString(call.query), {
        method: call.method,
        headers,
        body,
        signal,
        redirect: "manual",
      });
      text = await res.text();
    } catch (err) {
      if (signal.aborted) {
        throw this.#error({ status: 0, code: "timeout", title: "Timeout", detail: `No complete response within ${this.#timeoutMs} ms` });
      }
      throw this.#error({ status: 0, code: "network", title: "Network error", detail: `The request failed: ${describe(err)}` });
    }

    const expected = call.expect ?? [200];
    if (expected.includes(res.status)) return { status: res.status, text };
    if (res.status >= 200 && res.status < 300) {
      // Such as a proxy's or captive portal's 200 page: never take it for a delete that happened.
      throw this.#error({
        status: res.status,
        code: "invalid_response",
        title: res.statusText || "Unexpected response",
        detail: `Expected HTTP ${expected.join(" or ")}, got ${res.status}`,
      });
    }
    throw this.#problem(res, text);
  }

  /** Turns a non-2xx response into a KisaError. */
  #problem(res: Response, text: string): KisaError {
    const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
    const type = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const body = /^application\/(?:[\w.-]+\+)?json$/.test(type) ? parseJson(text) : undefined;

    if (isObject(body) && typeof body.code === "string" && body.code !== "") {
      const title = typeof body.title === "string" ? body.title : res.statusText || "Error";
      return this.#error({
        status: res.status,
        code: body.code as KisaErrorCode,
        title,
        detail: typeof body.detail === "string" ? body.detail : title,
        retryAfter,
        link: isLink(body.link) ? withDevices(body.link) : null,
        problem: body as unknown as Problem,
      });
    }

    const got = type === "" ? "no content type" : type;
    const redirected = res.status >= 300 && res.status < 400;
    return this.#error({
      status: res.status,
      code: "invalid_response",
      title: res.statusText || "Unexpected response",
      detail: redirected ? "The API answered with a redirect, which the client doesn't follow" : `Expected a problem document with HTTP ${res.status}, got ${got}`,
      retryAfter,
    });
  }

  /** Parses a 2xx body and checks its shape. */
  #json<T>(reply: Reply, check: (v: unknown) => v is T, what: string): T {
    const value = parseJson(reply.text);
    if (value === undefined || !check(value)) {
      throw this.#error({
        status: reply.status,
        code: "invalid_response",
        title: "Invalid response",
        detail: value === undefined ? "The response body is not JSON" : `The response is not ${what}`,
      });
    }
    return value;
  }

  #loop(field: string): KisaError {
    return this.#error({ status: 200, code: "invalid_response", title: "Invalid response", detail: `The API returned the same ${field} twice` });
  }

  /**
   * Every KisaError is made here, so that no part of the key can reach a
   * thrown value, even if a server or a custom fetch echoes it.
   */
  #error(init: KisaErrorInit): KisaError {
    const secret = this.#apiKey.slice(SECRET_START);
    return new KisaError(redact(init, secret) as KisaErrorInit);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost");
}

function normaliseBaseUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new TypeError("baseUrl must be a string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError("baseUrl must be an absolute URL");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalHost(url.hostname))) {
    throw new TypeError("baseUrl must use https (http only for localhost, 127.0.0.1 and *.localhost)");
  }
  if (url.username !== "" || url.password !== "") throw new TypeError("baseUrl must not contain a user name or password");
  if (url.search !== "" || url.hash !== "") throw new TypeError("baseUrl must not contain a query or fragment");
  let path = url.pathname;
  while (path.endsWith("/")) path = path.slice(0, -1);
  if (/\/v1$/i.test(path)) throw new TypeError("baseUrl must not end in /v1: the client adds it");
  return url.origin + path;
}

/** Encodes a path parameter, refusing values that would change the path's shape. */
function segment(name: string, value: unknown): string {
  if (typeof value !== "string" || value === "" || value === "." || value === "..") {
    throw new TypeError(`${name} must be a non-empty string other than "." or ".."`);
  }
  return encodeURIComponent(value);
}

function queryString(query: Call["query"]): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.append(name, String(value));
  }
  const s = params.toString();
  return s === "" ? "" : `?${s}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Retry-After as seconds: delta-seconds, or an HTTP date. */
/**
 * The longest wait a `Retry-After` is read as. Kısa asks for 60 seconds; a larger value, from a
 * proxy or a broken server, must not make a caller that waits for it wait for days (or, past
 * setTimeout's 24.8 days, not at all).
 */
const MAX_RETRY_AFTER = 3600;

function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v), MAX_RETRY_AFTER);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.min(MAX_RETRY_AFTER, Math.max(0, Math.ceil((at - Date.now()) / 1000)));
}

/** A short description of why fetch failed, such as `fetch failed (connect ECONNREFUSED …)`. */
function describe(err: unknown): string {
  if (!(err instanceof Error)) return typeof err === "string" ? err : "unknown error";
  const cause = err.cause instanceof Error && err.cause.message !== "" ? ` (${err.cause.message})` : "";
  return `${err.message || err.name}${cause}`;
}

/**
 * How deep redact() goes into a problem document. A server can nest a body deeper than the stack
 * allows recursion; no field the client reads is this deep, so deeper values become REDACTED.
 */
const REDACT_DEPTH = 32;

/** Replaces `secret` in every string of a JSON-like value. */
function redact(value: unknown, secret: string, depth = 0): unknown {
  if (typeof value === "string") return value.replaceAll(secret, REDACTED);
  if (!Array.isArray(value) && !isObject(value)) return value;
  if (depth >= REDACT_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, secret, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replaceAll(secret, REDACTED), redact(v, secret, depth + 1)]));
}

function isLink(v: unknown): v is Link {
  return isObject(v) && typeof v.id === "string" && typeof v.sealed === "boolean";
}

/** A Worker older than device destinations leaves both fields out: they read as null. */
function withDevices(link: Link): Link {
  const sent: Partial<Link> = link;
  return { ...link, ios_url: sent.ios_url ?? null, android_url: sent.android_url ?? null };
}

function batchWithDevices(r: BatchResult): BatchResult {
  if ("link" in r) return isLink(r.link) ? { ...r, link: withDevices(r.link) } : r;
  return isObject(r.error) && isLink(r.error.link) ? { ...r, error: { ...r.error, link: withDevices(r.error.link) } } : r;
}

function isLinkPage(v: unknown): v is LinkPage {
  return isObject(v) && Array.isArray(v.links) && v.links.every(isLink) && (v.next_cursor === null || typeof v.next_cursor === "string");
}

function isBatch(v: unknown): v is { results: BatchResult[] } {
  return isObject(v) && Array.isArray(v.results) && v.results.every((r) => isObject(r) && typeof r.status === "number");
}

function isRewriteResult(v: unknown): v is RewriteResult {
  return isObject(v) && typeof v.updated === "number" && Array.isArray(v.skipped) && (v.next === null || typeof v.next === "string");
}

function isMe(v: unknown): v is Me {
  return isObject(v) && isObject(v.app) && isObject(v.key);
}

function isStats(v: unknown): v is Stats | StatsOff {
  return isObject(v) && typeof v.analytics === "boolean";
}
