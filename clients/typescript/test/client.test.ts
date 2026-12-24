import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { KisaClient, KisaError, VERSION, type CreateLinkInput, type Link, type Stats } from "../src/index.js";

const KEY = "kisa_abcdefghijk2_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg";
const SECRET = KEY.slice(18);
const BASE = "https://api.short.example";

const LINK: Link = {
  id: "lnk_a2b3c4d5e6f7",
  kind: "chosen",
  sealed: false,
  slug: "a1b2",
  short_url: "https://s.example/k/a1b2",
  url: "https://example.com/l/a1b2",
  ios_url: "https://apps.apple.com/app/id1",
  android_url: null,
  origin: "https://example.com",
  expires_at: null,
  note: "Living room, shelf A",
  created_at: "2026-12-13T18:04:05.123Z",
  updated_at: "2026-12-13T18:04:05.123Z",
};

const STATS: Stats = {
  analytics: true,
  from: "2026-11-14",
  to: "2026-12-13",
  visits: 3,
  daily: [{ date: "2026-12-12", visits: 3 }],
  countries: [{ value: "TR", visits: 3 }],
  referrers: [{ value: "none", visits: 3 }],
  devices: [{ value: "mobile", visits: 3 }],
  browsers: [{ value: "safari", visits: 3 }],
};

interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
  init: RequestInit;
}

type Responder = Response | Error | ((req: Seen) => Response | Promise<Response>);

/** A fake fetch that records each request and answers from a queue. */
function fake(...queue: Responder[]): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fn = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const req: Seen = {
      method: init.method ?? "GET",
      url: new URL(input instanceof Request ? input.url : input),
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? init.body : null,
      init,
    };
    seen.push(req);
    const next = queue.shift();
    if (next === undefined) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(req) : next;
  };
  return { fetch: fn, seen };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function problem(status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  const body = { type: "about:blank", status, title: "Some Title", code, detail: `Detail for ${code}`, ...extra };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/problem+json", ...headers } });
}

function client(f: { fetch: typeof fetch }, extra: Partial<ConstructorParameters<typeof KisaClient>[0]> = {}): KisaClient {
  return new KisaClient({ baseUrl: BASE, apiKey: KEY, fetch: f.fetch, ...extra });
}

async function failure(p: Promise<unknown>): Promise<KisaError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof KisaError) return e;
    throw e;
  }
  throw new Error("expected a KisaError");
}

function only(f: { seen: Seen[] }): Seen {
  expect(f.seen).toHaveLength(1);
  return f.seen[0]!;
}

describe("constructor", () => {
  it("strips trailing slashes from baseUrl", () => {
    expect(new KisaClient({ baseUrl: "https://api.short.example/", apiKey: KEY }).baseUrl).toBe(BASE);
    expect(new KisaClient({ baseUrl: "https://API.short.example//", apiKey: KEY }).baseUrl).toBe(BASE);
    expect(new KisaClient({ baseUrl: "https://example.com/kisa/", apiKey: KEY }).baseUrl).toBe("https://example.com/kisa");
  });

  it("allows http only for localhost, 127.0.0.1 and *.localhost", () => {
    for (const baseUrl of ["http://localhost:8787", "http://127.0.0.1:8787/", "http://api.localhost:8787", "https://localhost"]) {
      expect(() => new KisaClient({ baseUrl, apiKey: KEY })).not.toThrow();
    }
    for (const baseUrl of ["http://api.short.example", "http://127.0.0.2", "http://localhost.example.com", "ftp://api.short.example"]) {
      expect(() => new KisaClient({ baseUrl, apiKey: KEY })).toThrow(TypeError);
    }
  });

  it("refuses unusable base URLs", () => {
    for (const baseUrl of ["api.short.example", "", "https://user:pw@api.short.example", "https://api.short.example/?a=1", "https://api.short.example/#x", "https://api.short.example/v1", "https://api.short.example/v1/"]) {
      expect(() => new KisaClient({ baseUrl, apiKey: KEY })).toThrow(TypeError);
    }
  });

  it("checks the key format without echoing the key", () => {
    const bad = [
      `${KEY}\n`,
      ` ${KEY}`,
      KEY.replace("kisa_", "kiza_"),
      KEY.replace("abcdefghijk2", "abcdefghijk1"),
      KEY.replace("abcdefghijk2", "ABCDEFGHIJK2"),
      KEY.slice(0, -1),
      `${KEY}x`,
      KEY.replace("_0123", "-0123"),
      "",
    ];
    for (const apiKey of bad) {
      let thrown: unknown;
      try {
        new KisaClient({ baseUrl: BASE, apiKey });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      const text = `${String(thrown)} ${(thrown as Error).stack ?? ""} ${inspect(thrown)}`;
      expect(text).not.toContain(SECRET.slice(0, 20));
    }
    expect(() => new KisaClient({ baseUrl: BASE, apiKey: 42 as unknown as string })).toThrow(TypeError);
  });

  it("checks timeoutMs, userAgent and fetch", () => {
    for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31]) {
      expect(() => new KisaClient({ baseUrl: BASE, apiKey: KEY, timeoutMs })).toThrow(TypeError);
    }
    for (const userAgent of ["", "  ", "a\r\nX-Evil: 1", "caf\u00e9/1.0", "tab\there", "emoji/\u{1F600}"]) {
      expect(() => new KisaClient({ baseUrl: BASE, apiKey: KEY, userAgent })).toThrow(TypeError);
    }
    expect(() => new KisaClient({ baseUrl: BASE, apiKey: KEY, fetch: "no" as unknown as typeof fetch })).toThrow(TypeError);
    expect(() => new KisaClient(undefined as unknown as { baseUrl: string; apiKey: string })).toThrow(TypeError);
  });

  it("uses the global fetch by default", async () => {
    const f = fake(json(200, { app: {}, key: {} }));
    const original = globalThis.fetch;
    globalThis.fetch = f.fetch;
    try {
      await new KisaClient({ baseUrl: BASE, apiKey: KEY }).me();
    } finally {
      globalThis.fetch = original;
    }
    expect(only(f).url.href).toBe(`${BASE}/v1/me`);
  });

  it("keeps VERSION in step with package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe("requests", () => {
  it("sends the key as a bearer token, with no body or content type on a GET", async () => {
    const f = fake(json(200, { app: {}, key: {} }));
    await client(f).me();
    const req = only(f);
    expect(req.method).toBe("GET");
    expect(req.url.href).toBe(`${BASE}/v1/me`);
    expect(req.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(req.headers.get("x-api-key")).toBeNull();
    expect(req.headers.get("accept")).toBe("application/json, application/problem+json");
    expect(req.headers.get("user-agent")).toBe(`kisa-client/${VERSION}`);
    expect(req.headers.has("content-type")).toBe(false);
    expect(req.body).toBeNull();
    expect(req.init.redirect).toBe("manual");
    expect(req.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends a custom User-Agent", async () => {
    const f = fake(json(200, { app: {}, key: {} }));
    await client(f, { userAgent: "photo-album/2.1" }).me();
    expect(only(f).headers.get("user-agent")).toBe("photo-album/2.1");
  });

  it("keeps a path in baseUrl", async () => {
    const f = fake(json(200, { app: {}, key: {} }));
    await client(f, { baseUrl: "https://example.com/kisa/" }).me();
    expect(only(f).url.href).toBe("https://example.com/kisa/v1/me");
  });

  it("createLink: POST /v1/links with the input as JSON", async () => {
    const f = fake(json(201, LINK));
    const input: CreateLinkInput = { url: "https://example.com/l/a1b2", slug: "A1B2", expires_at: null, note: "Shelf", sealed: false };
    await client(f).createLink(input);
    const req = only(f);
    expect(req.method).toBe("POST");
    expect(req.url.href).toBe(`${BASE}/v1/links`);
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(req.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(req.body!)).toEqual(input);
  });

  it("createLinks: POST /v1/links/batch with { links }", async () => {
    const f = fake(json(200, { results: [] }));
    const inputs = [{ url: "https://example.com/1" }, { url: "https://example.com/2", slug: "two" }];
    await client(f).createLinks(inputs);
    const req = only(f);
    expect(req.method).toBe("POST");
    expect(req.url.href).toBe(`${BASE}/v1/links/batch`);
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(req.body!)).toEqual({ links: inputs });
  });

  it("listLinks: GET /v1/links with only the parameters given", async () => {
    const f = fake(json(200, { links: [], next_cursor: null }), json(200, { links: [], next_cursor: null }), json(200, { links: [], next_cursor: null }));
    const c = client(f);
    await c.listLinks();
    await c.listLinks({ limit: 10, cursor: "eyJhIjoxfQ", origin: "https://example.com" });
    await c.listLinks({ cursor: null, limit: undefined });
    const [plain, full, nulls] = f.seen;
    expect(plain!.method).toBe("GET");
    expect(plain!.url.href).toBe(`${BASE}/v1/links`);
    expect(full!.url.pathname).toBe("/v1/links");
    expect(Object.fromEntries(full!.url.searchParams)).toEqual({ limit: "10", cursor: "eyJhIjoxfQ", origin: "https://example.com" });
    expect(full!.url.search).toBe("?limit=10&cursor=eyJhIjoxfQ&origin=https%3A%2F%2Fexample.com");
    expect(nulls!.url.search).toBe("");
    expect(f.seen.every((r) => !r.headers.has("content-type") && r.body === null)).toBe(true);
  });

  it("getLink: GET /v1/links/{id}, encoded", async () => {
    const f = fake(json(200, LINK), json(200, LINK));
    await client(f).getLink("lnk_a2b3c4d5e6f7");
    await client(f).getLink("a/b?c#d");
    expect(f.seen[0]!.method).toBe("GET");
    expect(f.seen[0]!.url.href).toBe(`${BASE}/v1/links/lnk_a2b3c4d5e6f7`);
    expect(f.seen[1]!.url.pathname).toBe("/v1/links/a%2Fb%3Fc%23d");
    expect(f.seen[1]!.url.search).toBe("");
  });

  it("getLinkBySlug: GET /v1/links/by-slug/{slug}, encoded", async () => {
    const f = fake(json(200, LINK), json(200, LINK));
    await client(f).getLinkBySlug("Shelf-A1");
    await client(f).getLinkBySlug("a b/c");
    expect(f.seen[0]!.method).toBe("GET");
    expect(f.seen[0]!.url.href).toBe(`${BASE}/v1/links/by-slug/Shelf-A1`);
    expect(f.seen[1]!.url.pathname).toBe("/v1/links/by-slug/a%20b%2Fc");
  });

  it("updateLink: PATCH /v1/links/{id} with only the keys present", async () => {
    const f = fake(json(200, LINK), json(200, LINK), json(200, LINK));
    const c = client(f);
    await c.updateLink("lnk_a2b3c4d5e6f7", { note: null });
    await c.updateLink("lnk_a2b3c4d5e6f7", { url: "https://example.com/new", expires_at: undefined });
    await c.updateLink("lnk_a2b3c4d5e6f7", { expires_at: null, note: "x" });
    for (const req of f.seen) {
      expect(req.method).toBe("PATCH");
      expect(req.url.href).toBe(`${BASE}/v1/links/lnk_a2b3c4d5e6f7`);
      expect(req.headers.get("content-type")).toBe("application/json");
    }
    expect(f.seen.map((r) => r.body)).toEqual(['{"note":null}', '{"url":"https://example.com/new"}', '{"expires_at":null,"note":"x"}']);
  });

  it("deleteLink: DELETE /v1/links/{id} with no body, resolving on 204", async () => {
    const f = fake(new Response(null, { status: 204 }));
    await expect(client(f).deleteLink("lnk_a2b3c4d5e6f7")).resolves.toBeUndefined();
    const req = only(f);
    expect(req.method).toBe("DELETE");
    expect(req.url.href).toBe(`${BASE}/v1/links/lnk_a2b3c4d5e6f7`);
    expect(req.headers.has("content-type")).toBe(false);
    expect(req.body).toBeNull();
  });

  it("takes only the success status each call has: a 200 page is no delete, a 202 no create", async () => {
    const page = new Response("<html>Welcome to the hotel network</html>", { status: 200, headers: { "content-type": "text/html" } });
    const del = await client(fake(page)).deleteLink("lnk_a2b3c4d5e6f7").catch((e: unknown) => e);
    expect(del).toBeInstanceOf(KisaError);
    expect((del as KisaError).code).toBe("invalid_response");
    const made = await client(fake(json(202, LINK))).createLink({ url: "https://example.com/" }).catch((e: unknown) => e);
    expect((made as KisaError).code).toBe("invalid_response");
    const me = await client(fake(new Response(null, { status: 204 }))).me().catch((e: unknown) => e);
    expect((me as KisaError).code).toBe("invalid_response");
  });

  it("rewriteOrigin: POST /v1/links/rewrite-origin, sending after only when given", async () => {
    const page = { updated: 0, skipped: [], next: null };
    const f = fake(json(200, page), json(200, page), json(200, page));
    const c = client(f);
    await c.rewriteOrigin({ from: "https://old.example.org", to: "https://new.example.org" });
    await c.rewriteOrigin({ from: "https://old.example.org", to: "https://new.example.org", after: null });
    await c.rewriteOrigin({ from: "https://old.example.org", to: "https://new.example.org", after: "lnk_a2b3c4d5e6f7" });
    for (const req of f.seen) {
      expect(req.method).toBe("POST");
      expect(req.url.href).toBe(`${BASE}/v1/links/rewrite-origin`);
      expect(req.headers.get("content-type")).toBe("application/json");
    }
    expect(f.seen.map((r) => JSON.parse(r.body!) as unknown)).toEqual([
      { from: "https://old.example.org", to: "https://new.example.org" },
      { from: "https://old.example.org", to: "https://new.example.org", after: null },
      { from: "https://old.example.org", to: "https://new.example.org", after: "lnk_a2b3c4d5e6f7" },
    ]);
  });

  it("stats: GET /v1/stats with from, to and bots=include", async () => {
    const f = fake(json(200, { analytics: false }), json(200, { analytics: false }), json(200, { analytics: false }));
    const c = client(f);
    await c.stats();
    await c.stats({ from: "2026-11-01", to: "2026-11-30", includeBots: true });
    await c.stats({ includeBots: false });
    expect(f.seen[0]!.method).toBe("GET");
    expect(f.seen[0]!.url.href).toBe(`${BASE}/v1/stats`);
    expect(f.seen[1]!.url.search).toBe("?from=2026-11-01&to=2026-11-30&bots=include");
    expect(f.seen[2]!.url.search).toBe("");
    expect(f.seen.every((r) => !r.headers.has("content-type") && r.body === null)).toBe(true);
  });

  it("linkStats: GET /v1/links/{id}/stats", async () => {
    const f = fake(json(200, { analytics: false }), json(200, { analytics: false }));
    await client(f).linkStats("lnk_a2b3c4d5e6f7");
    await client(f).linkStats("lnk_a2b3c4d5e6f7", { from: "2026-12-01", includeBots: true });
    expect(f.seen[0]!.method).toBe("GET");
    expect(f.seen[0]!.url.href).toBe(`${BASE}/v1/links/lnk_a2b3c4d5e6f7/stats`);
    expect(f.seen[1]!.url.search).toBe("?from=2026-12-01&bots=include");
  });

  it("refuses path parameters that would change the path, without a request", async () => {
    const f = fake();
    const c = client(f);
    for (const bad of ["", ".", ".."]) {
      await expect(c.getLink(bad)).rejects.toThrow(TypeError);
      await expect(c.getLinkBySlug(bad)).rejects.toThrow(TypeError);
      await expect(c.updateLink(bad, {})).rejects.toThrow(TypeError);
      await expect(c.deleteLink(bad)).rejects.toThrow(TypeError);
      await expect(c.linkStats(bad)).rejects.toThrow(TypeError);
    }
    await expect(c.getLink(undefined as unknown as string)).rejects.toThrow(TypeError);
    expect(f.seen).toHaveLength(0);
  });
});

describe("responses", () => {
  it("parses me()", async () => {
    const me = { app: { id: "gezi", name: "Gezi Fotoğrafları", prefix: "k", analytics: true }, key: { id: "abcdefghijk2", label: null, allowed_hosts: ["example.com"], created_at: "2026-12-13T00:00:00.000Z" }, version: "0.1.0" };
    await expect(client(fake(json(200, me))).me()).resolves.toEqual(me);
  });

  it("createLink: created is true for 201 and false for 200", async () => {
    const c = client(fake(json(201, LINK), json(200, LINK)));
    await expect(c.createLink({ url: LINK.url! })).resolves.toEqual({ link: LINK, created: true });
    await expect(c.createLink({ url: LINK.url! })).resolves.toEqual({ link: LINK, created: false });
  });

  it("createLinks returns each item's result", async () => {
    const results = [
      { status: 201, link: LINK },
      { status: 200, link: LINK },
      { status: 409, error: { type: "about:blank", status: 409, title: "Conflict", code: "slug_taken", detail: "taken", link: LINK } },
    ];
    const out = await client(fake(json(200, { results }))).createLinks([{ url: "https://example.com/" }]);
    expect(out).toEqual(results);
    const failed = out[2]!;
    expect("error" in failed && failed.error.link).toEqual(LINK);
  });

  it("parses listLinks, getLink, updateLink and rewriteOrigin", async () => {
    const page = { links: [LINK], next_cursor: "abc" };
    const rewrite = { updated: 2, skipped: [{ id: "lnk_a2b3c4d5e6f7", reason: "url_taken" }], next: null };
    const c = client(fake(json(200, page), json(200, LINK), json(200, LINK), json(200, rewrite)));
    await expect(c.listLinks()).resolves.toEqual(page);
    await expect(c.getLink(LINK.id)).resolves.toEqual(LINK);
    await expect(c.updateLink(LINK.id, { note: null })).resolves.toEqual(LINK);
    await expect(c.rewriteOrigin({ from: "https://a.example", to: "https://b.example" })).resolves.toEqual(rewrite);
  });

  it("returns stats, and { analytics: false } when analytics are off", async () => {
    const c = client(fake(json(200, STATS), json(200, { analytics: false })));
    await expect(c.stats()).resolves.toEqual(STATS);
    await expect(c.linkStats(LINK.id)).resolves.toEqual({ analytics: false });
  });

  it("rejects a 2xx body that isn't JSON or isn't the right shape", async () => {
    const c = client(fake(new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }), json(201, { id: 7 }), json(200, { links: "nope" })));
    const notJson = await failure(c.me());
    expect([notJson.status, notJson.code, notJson.problem]).toEqual([200, "invalid_response", null]);
    expect(notJson.message).toBe("200 invalid_response: The response body is not JSON");
    expect((await failure(c.createLink({ url: "https://example.com/" }))).code).toBe("invalid_response");
    expect((await failure(c.listLinks())).code).toBe("invalid_response");
  });
});

describe("errors", () => {
  it("maps a problem document to a KisaError", async () => {
    const err = await failure(client(fake(problem(403, "host_not_allowed"))).createLink({ url: "https://evil.com/" }));
    expect(err).toBeInstanceOf(KisaError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("KisaError");
    expect(err.status).toBe(403);
    expect(err.code).toBe("host_not_allowed");
    expect(err.title).toBe("Some Title");
    expect(err.detail).toBe("Detail for host_not_allowed");
    expect(err.message).toBe("403 host_not_allowed: Detail for host_not_allowed");
    expect(err.retryAfter).toBeNull();
    expect(err.link).toBeNull();
    expect(err.problem).toEqual({ type: "about:blank", status: 403, title: "Some Title", code: "host_not_allowed", detail: "Detail for host_not_allowed" });
  });

  it("reads Retry-After as seconds or as an HTTP date", async () => {
    const limited = await failure(client(fake(problem(429, "rate_limited", {}, { "retry-after": "60" }))).me());
    expect([limited.status, limited.code, limited.retryAfter]).toEqual([429, "rate_limited", 60]);

    const at = new Date(Date.now() + 120_000).toUTCString();
    const down = await failure(client(fake(problem(503, "unavailable", {}, { "retry-after": at }))).stats());
    expect(down.retryAfter).toBeGreaterThanOrEqual(118);
    expect(down.retryAfter).toBeLessThanOrEqual(120);

    const junk = await failure(client(fake(problem(503, "unavailable", {}, { "retry-after": "soon" }))).stats());
    expect(junk.retryAfter).toBeNull();
  });

  it("reads at most an hour from Retry-After, however it is written", async () => {
    for (const value of ["3601", "9".repeat(400), "Fri, 31 Dec 9999 23:59:59 GMT"]) {
      const err = await failure(client(fake(problem(429, "rate_limited", {}, { "retry-after": value }))).me());
      expect(err.retryAfter).toBe(3600);
    }
  });

  it("turns a problem nested past the stack's depth into a KisaError", async () => {
    // Written out, as JSON.stringify would itself run out of stack; JSON.parse doesn't.
    const deep = `${"[".repeat(200_000)}"${KEY}"${"]".repeat(200_000)}`;
    const body = `{"type":"about:blank","status":400,"title":"Bad","code":"invalid_request","detail":"Bad ${KEY}","extra":${deep}}`;
    const res = new Response(body, { status: 400, headers: { "content-type": "application/problem+json" } });
    const err = await failure(client(fake(res)).me());
    expect([err.status, err.code, err.detail]).toEqual([400, "invalid_request", "Bad kisa_abcdefghijk2_[redacted]"]);
  });

  it("exposes the existing link in a slug_taken problem", async () => {
    const sealedView = { ...LINK, sealed: true, slug: null, short_url: null, url: null };
    const c = client(fake(problem(409, "slug_taken", { link: sealedView }), problem(409, "slug_taken")));
    const withLink = await failure(c.createLink({ url: "https://example.com/other", slug: "a1b2" }));
    expect(withLink.code).toBe("slug_taken");
    expect(withLink.link).toEqual(sealedView);
    expect(withLink.problem).toMatchObject({ code: "slug_taken", link: sealedView });
    const withoutLink = await failure(c.createLink({ url: "https://example.com/other", slug: "a1b2" }));
    expect(withoutLink.link).toBeNull();
  });

  it("maps a non-JSON 502 to invalid_response", async () => {
    const html = new Response("<html><body>Bad gateway</body></html>", { status: 502, statusText: "Bad Gateway", headers: { "content-type": "text/html; charset=UTF-8" } });
    const err = await failure(client(fake(html)).me());
    expect([err.status, err.code, err.title, err.problem, err.link, err.retryAfter]).toEqual([502, "invalid_response", "Bad Gateway", null, null, null]);
    expect(err.message).toBe("502 invalid_response: Expected a problem document with HTTP 502, got text/html");
  });

  it("maps JSON that isn't a problem, and redirects, to invalid_response", async () => {
    const c = client(fake(json(500, { error: "boom" }), new Response(null, { status: 308, headers: { location: "https://elsewhere.example/" } })));
    const notProblem = await failure(c.me());
    expect([notProblem.status, notProblem.code, notProblem.problem]).toEqual([500, "invalid_response", null]);
    const redirect = await failure(c.me());
    expect([redirect.status, redirect.code]).toEqual([308, "invalid_response"]);
  });

  it("maps a network failure to status 0, code network", async () => {
    const f = fake(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:8787") }));
    const err = await failure(client(f).me());
    expect([err.status, err.code, err.title, err.retryAfter, err.problem]).toEqual([0, "network", "Network error", null, null]);
    expect(err.message).toBe("0 network: The request failed: fetch failed (connect ECONNREFUSED 127.0.0.1:8787)");
  });

  it("maps a timeout to status 0, code timeout", async () => {
    const hang = (req: Seen): Promise<Response> =>
      new Promise((_, reject) => {
        const signal = req.init.signal!;
        signal.addEventListener("abort", () => {
          reject(signal.reason as Error);
        });
      });
    const err = await failure(client(fake(hang), { timeoutMs: 20 }).me());
    expect([err.status, err.code, err.title]).toEqual([0, "timeout", "Timeout"]);
    expect(err.message).toBe("0 timeout: No complete response within 20 ms");
  });

  it("applies the timeout while reading the body too", async () => {
    const slowBody = (req: Seen): Response => {
      const signal = req.init.signal!;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"app":'));
          signal.addEventListener("abort", () => {
            controller.error(signal.reason);
          });
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    };
    const err = await failure(client(fake(slowBody), { timeoutMs: 20 }).me());
    expect([err.status, err.code]).toEqual([0, "timeout"]);
  });

  it("never retries", async () => {
    const f = fake(problem(503, "unavailable", {}, { "retry-after": "60" }), json(200, { analytics: false }));
    const err = await failure(client(f).stats());
    expect(err.code).toBe("unavailable");
    expect(f.seen).toHaveLength(1);
  });
});

describe("iterators", () => {
  const link = (n: number): Link => ({ ...LINK, id: `lnk_${"a".repeat(11)}${n}` });

  it("links() follows next_cursor until it is null", async () => {
    const f = fake(
      json(200, { links: [link(2), link(3)], next_cursor: "c1" }),
      json(200, { links: [link(4)], next_cursor: "c2" }),
      json(200, { links: [], next_cursor: null }),
    );
    const ids: string[] = [];
    for await (const l of client(f).links({ limit: 2, origin: "https://example.com" })) ids.push(l.id);
    expect(ids).toEqual([link(2).id, link(3).id, link(4).id]);
    expect(f.seen.map((r) => Object.fromEntries(r.url.searchParams))).toEqual([
      { limit: "2", origin: "https://example.com" },
      { limit: "2", origin: "https://example.com", cursor: "c1" },
      { limit: "2", origin: "https://example.com", cursor: "c2" },
    ]);
  });

  it("links() fetches lazily and stops when the loop stops", async () => {
    const f = fake(json(200, { links: [link(2), link(3)], next_cursor: "c1" }));
    const iterable = client(f).links();
    expect(f.seen).toHaveLength(0);
    for await (const l of iterable) {
      expect(l.id).toBe(link(2).id);
      break;
    }
    expect(f.seen).toHaveLength(1);
  });

  it("links() refuses a cursor that doesn't move", async () => {
    const f = fake(json(200, { links: [link(2)], next_cursor: "c1" }), json(200, { links: [link(3)], next_cursor: "c1" }));
    const ids: string[] = [];
    const err = await failure(
      (async () => {
        for await (const l of client(f).links()) ids.push(l.id);
      })(),
    );
    expect(err.code).toBe("invalid_response");
    expect(ids).toEqual([link(2).id, link(3).id]);
  });

  it("links() passes errors through", async () => {
    const f = fake(json(200, { links: [link(2)], next_cursor: "c1" }), problem(429, "rate_limited", {}, { "retry-after": "60" }));
    const ids: string[] = [];
    const err = await failure(
      (async () => {
        for await (const l of client(f).links()) ids.push(l.id);
      })(),
    );
    expect([err.code, err.retryAfter]).toEqual(["rate_limited", 60]);
    expect(ids).toEqual([link(2).id]);
  });

  it("rewriteOriginAll() calls again with after = next until next is null", async () => {
    const f = fake(
      json(200, { updated: 200, skipped: [], next: "lnk_aaaaaaaaaaa2" }),
      json(200, { updated: 199, skipped: [{ id: "lnk_aaaaaaaaaaa3", reason: "url_taken" }], next: "lnk_aaaaaaaaaaa4" }),
      json(200, { updated: 5, skipped: [{ id: "lnk_aaaaaaaaaaa5", reason: "too_long" }], next: null }),
    );
    const out = await client(f).rewriteOriginAll({ from: "https://old.example.org", to: "https://new.example.org" });
    expect(out).toEqual({
      updated: 404,
      skipped: [
        { id: "lnk_aaaaaaaaaaa3", reason: "url_taken" },
        { id: "lnk_aaaaaaaaaaa5", reason: "too_long" },
      ],
    });
    expect(f.seen.map((r) => (JSON.parse(r.body!) as { after: unknown }).after)).toEqual([null, "lnk_aaaaaaaaaaa2", "lnk_aaaaaaaaaaa4"]);
    expect(f.seen.every((r) => r.url.pathname === "/v1/links/rewrite-origin" && r.method === "POST")).toBe(true);
  });

  it("rewriteOriginAll() refuses a next that doesn't move, and passes errors through", async () => {
    const stuck = fake(json(200, { updated: 0, skipped: [], next: "lnk_aaaaaaaaaaa2" }), json(200, { updated: 0, skipped: [], next: "lnk_aaaaaaaaaaa2" }));
    expect((await failure(client(stuck).rewriteOriginAll({ from: "https://a.example", to: "https://b.example" }))).code).toBe("invalid_response");

    const limited = fake(json(200, { updated: 200, skipped: [], next: "lnk_aaaaaaaaaaa2" }), problem(429, "rate_limited", {}, { "retry-after": "60" }));
    const err = await failure(client(limited).rewriteOriginAll({ from: "https://a.example", to: "https://b.example" }));
    expect([err.code, err.retryAfter]).toEqual(["rate_limited", 60]);
    expect(limited.seen).toHaveLength(2);
  });
});

describe("the key stays secret", () => {
  /** Everything a caller could see or log about a value. */
  function exposed(value: unknown): string {
    const parts = [String(value), JSON.stringify(value) ?? "", inspect(value, { depth: Infinity, showHidden: true })];
    if (value instanceof Error) parts.push(value.message, value.stack ?? "");
    return parts.join("\n");
  }

  function expectNoKey(value: unknown): void {
    const text = exposed(value);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(SECRET);
  }

  it("isn't visible on the client", () => {
    const c = client(fake());
    expectNoKey(c);
    expect(Object.keys(c)).toEqual(["baseUrl"]);
  });

  it("goes only in the Authorization header", async () => {
    const f = fake(json(201, LINK));
    await client(f).createLink({ url: "https://example.com/" });
    const req = only(f);
    expect(req.url.href).not.toContain(SECRET);
    expect(req.body).not.toContain(SECRET);
    const others = [...req.headers].filter(([name]) => name !== "authorization");
    expect(JSON.stringify(others)).not.toContain(SECRET);
  });

  it("never appears in an error, even when echoed back", async () => {
    const echo = { title: `Bad ${KEY}`, detail: `Key ${KEY} and secret ${SECRET}`, [KEY]: [SECRET], link: { ...LINK, note: KEY } };
    const errors = [
      await failure(client(fake(problem(401, "unauthorized", echo))).me()),
      await failure(client(fake(problem(409, "slug_taken", echo))).createLink({ url: "https://example.com/", slug: "x" })),
      await failure(client(fake(new TypeError(`fetch failed for ${KEY}`, { cause: new Error(`header Bearer ${KEY}`) }))).me()),
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a custom fetch may reject with anything
      await failure(client(fake(() => Promise.reject(`bearer ${KEY}`))).me()),
      await failure(client(fake(new Response(KEY, { status: 502, statusText: KEY, headers: { "content-type": `text/plain; x=${KEY}` } }))).me()),
      await failure(client(fake(new Response(KEY, { status: 200 }))).me()),
      await failure(client(fake(json(400, { code: "invalid_request" }))).me()),
    ];
    for (const err of errors) expectNoKey(err);
    expect(errors[0]!.detail).toBe("Key kisa_abcdefghijk2_[redacted] and secret [redacted]");
    expect(errors[1]!.link?.note).toBe("kisa_abcdefghijk2_[redacted]");
  });

  it("never appears in a timeout", async () => {
    const hang = (req: Seen): Promise<Response> =>
      new Promise((_, reject) => {
        req.init.signal!.addEventListener("abort", () => {
          reject(new Error(`aborted ${KEY}`));
        });
      });
    expectNoKey(await failure(client(fake(hang), { timeoutMs: 10 }).me()));
  });
});

describe("a Worker older than device destinations", () => {
  const old: Partial<Link> = { ...LINK };
  delete old.ios_url;
  delete old.android_url;
  const read = { ...LINK, ios_url: null, android_url: null };

  it("has them read as null wherever a link comes back", async () => {
    const results = [{ status: 201, link: old }, { status: 409, error: { type: "about:blank", status: 409, title: "Conflict", code: "slug_taken", detail: "x", link: old } }];
    const c = client(fake(json(201, old), json(200, old), json(200, old), json(200, old), json(200, { links: [old], next_cursor: null }), json(200, { results }), problem(409, "slug_taken", { link: old })));
    const input = { url: "https://example.com/" };
    expect((await c.createLink(input)).link).toStrictEqual(read);
    expect(await c.getLink("lnk_a2b3c4d5e6f7")).toStrictEqual(read);
    expect(await c.getLinkBySlug("a1b2")).toStrictEqual(read);
    expect(await c.updateLink("lnk_a2b3c4d5e6f7", { ios_url: null })).toStrictEqual(read);
    expect((await c.listLinks()).links).toStrictEqual([read]);
    const [made, taken] = await c.createLinks([input, input]);
    expect(made).toStrictEqual({ status: 201, link: read });
    expect(taken !== undefined && "error" in taken && taken.error.link).toStrictEqual(read);
    const refused = await c.createLink(input).catch((e: unknown) => e);
    expect(refused instanceof KisaError && refused.link).toStrictEqual(read);
  });
});
