import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { api, API, body, brokenD1, call, harness, hookedD1, resetDb, seed, SHORT, T0, type Harness, type Seed } from "./helpers";
import { VERSION } from "../src/version";

interface Link {
  id: string;
  slug: string | null;
  short_url: string | null;
  url: string | null;
  kind: string;
  sealed: boolean;
  expires_at: string | null;
  note: string | null;
}

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

describe("authentication", () => {
  it("requires a key", async () => {
    const res = await call(h, "GET", `https://${API}/v1/me`);
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect((await body(res)).code).toBe("unauthorized");
  });

  it.each([
    ["a malformed key", "nonsense"],
    ["an unknown key", `kisa_${"a".repeat(12)}_${"A".repeat(43)}`],
  ])("refuses %s", async (_, key) => {
    expect((await api(h, key, "GET", "/v1/me")).status).toBe(401);
  });

  it("refuses the right ID with the wrong secret", async () => {
    const wrong = `${s.keyA.slice(0, -4)}${s.keyA.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    expect((await api(h, wrong, "GET", "/v1/me")).status).toBe(401);
  });

  it("accepts X-Api-Key, but not two key headers at once", async () => {
    expect((await call(h, "GET", `https://${API}/v1/me`, { headers: { "x-api-key": s.keyA } })).status).toBe(200);
    const both = await call(h, "GET", `https://${API}/v1/me`, { headers: { "x-api-key": s.keyA, authorization: `Bearer ${s.keyA}` } });
    expect(both.status).toBe(400);
  });

  it("describes the key and app without secrets", async () => {
    const res = await api(h, s.keyA, "GET", "/v1/me");
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      app: { id: "alpha", prefix: "a", analytics: true },
      key: { id: s.keyAId, allowed_hosts: ["example.com", "*.example.org", "http://plain.example.net"] },
      version: VERSION,
    });
    expect(text).not.toContain(s.keyA.split("_")[2]!);
    expect(text).not.toContain("hash");
  });

  it("refuses revoked keys and suspended apps", async () => {
    await env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(T0, s.keyAId).run();
    expect((await api(h, s.keyA, "GET", "/v1/me")).status).toBe(401);
    await env.DB.prepare("UPDATE apps SET suspended_at = ? WHERE id = 'beta'").bind(T0).run();
    const res = await api(h, s.keyB, "GET", "/v1/me");
    expect(res.status).toBe(403);
    expect((await body(res)).code).toBe("app_suspended");
  });

  it("rate-limits per key", async () => {
    h.rlKey.allow = false;
    const res = await api(h, s.keyA, "GET", "/v1/me");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });

  it("records last use", async () => {
    await api(h, s.keyA, "GET", "/v1/me");
    const row = await env.DB.prepare("SELECT last_used_at FROM api_keys WHERE id = ?").bind(s.keyAId).first<{ last_used_at: number }>();
    expect(row?.last_used_at).toBe(T0);
  });
});

describe("responses", () => {
  it("carry the API headers and no CORS", async () => {
    const res = await api(h, s.keyA, "GET", "/v1/me", undefined, { origin: "https://evil.example" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers 404 outside /v1 and 405 with Allow for wrong methods", async () => {
    expect((await call(h, "GET", `https://${API}/`)).status).toBe(404);
    const res = await api(h, s.keyA, "PUT", "/v1/links");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, POST");
  });

  it("insists on JSON bodies of a sensible size with known fields", async () => {
    const plain = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}`, "content-type": "text/plain" }, body: "{}" });
    expect(plain.status).toBe(415);
    const big = await api(h, s.keyA, "POST", "/v1/links", { url: `https://example.com/${"a".repeat(20_000)}` });
    expect(big.status).toBe(413);
    const extra = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/", colour: "red" });
    expect(extra.status).toBe(400);
  });

  it("returns 503 when D1 is down", async () => {
    const res = await call(h, "GET", `https://${API}/v1/me`, { headers: { authorization: `Bearer ${s.keyA}` }, env: { DB: brokenD1 } });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
  });
});

describe("creating links", () => {
  it("generates a slug and reuses it for the same permanent URL", async () => {
    const first = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/page" });
    expect(first.status).toBe(201);
    const a = await body<Link>(first);
    expect(a.slug).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{7}$/);
    expect(a.short_url).toBe(`https://${SHORT}/${a.slug}`);
    expect(a.kind).toBe("generated");

    const again = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/page" });
    expect(again.status).toBe(200);
    expect((await body<Link>(again)).id).toBe(a.id);
  });

  it("gives expiring links their own slug each time", async () => {
    const expires_at = new Date(T0 + 86_400_000).toISOString();
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x", expires_at }));
    const b = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x", expires_at }));
    expect(a.id).not.toBe(b.id);
    const soon = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x", expires_at: new Date(T0 + 30_000).toISOString() });
    expect(soon.status).toBe(400);
  });

  it("puts chosen slugs under the app's prefix, case-insensitively and idempotently", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/cv", slug: "My-CV" });
    expect(res.status).toBe(201);
    const link = await body<Link>(res);
    expect(link.slug).toBe("my-cv");
    expect(link.short_url).toBe(`https://${SHORT}/a/my-cv`);

    const same = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/cv", slug: "my-cv" });
    expect(same.status).toBe(200);

    const clash = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/other", slug: "MY-CV" });
    expect(clash.status).toBe(409);
    const problem = await body<{ code: string; link: Link }>(clash);
    expect(problem.code).toBe("slug_taken");
    expect(problem.link.id).toBe(link.id);
  });

  it("keeps apps apart: the same slug text is a different path per app", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/a", slug: "same" }));
    const resB = await api(h, s.keyB, "POST", "/v1/links", { url: "https://example.com/b", slug: "same" });
    expect(resB.status).toBe(201);
    const b = await body<Link>(resB);
    expect(a.short_url).toBe(`https://${SHORT}/a/same`);
    expect(b.short_url).toBe(`https://${SHORT}/b/same`);
  });

  it("checks the destination against the key's hosts", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://evil.com/" });
    expect(res.status).toBe(403);
    expect((await body(res)).code).toBe("host_not_allowed");
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: "https://deep.sub.example.org/" })).status).toBe(201);
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: "http://plain.example.net/" })).status).toBe(201);
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: "http://example.com/" })).status).toBe(403);
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: `https://${SHORT}/a/x` })).status).toBe(400);
  });

  it("does not write when the key is revoked between check and write", async () => {
    const db = hookedD1(env.DB, async () => {
      await env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(T0, s.keyAId).run();
    });
    const res = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { url: "https://example.com/race", slug: "race" }, env: { DB: db } });
    expect(res.status).toBe(401);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM links").first<{ n: number }>();
    expect(count?.n).toBe(0);
    const paths = await env.DB.prepare("SELECT COUNT(*) AS n FROM paths WHERE path = 'a/race'").first<{ n: number }>();
    expect(paths?.n).toBe(0);
  });
});

describe("sealed links", () => {
  const slug = "k7m2p9q4x8r3t6w2y5z8a3b6c9";

  it("need a long slug", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/share/1", slug: "short", sealed: true });
    expect(res.status).toBe(400);
  });

  it("reveal the slug and URL only when created", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/share/secret-token", slug, sealed: true });
    expect(res.status).toBe(201);
    const created = await body<Link>(res);
    expect(created.short_url).toBe(`https://${SHORT}/a/${slug}`);
    expect(created.url).toBe("https://example.com/share/secret-token");

    const got = await body<Link>(await api(h, s.keyA, "GET", `/v1/links/${created.id}`));
    expect(got).toMatchObject({ sealed: true, slug: null, short_url: null, url: null });

    const list = await (await api(h, s.keyA, "GET", "/v1/links")).text();
    expect(list).not.toContain(slug);
    expect(list).not.toContain("secret-token");

    const audit = await env.DB.prepare("SELECT detail FROM audit_log").all<{ detail: string }>();
    for (const row of audit.results) {
      expect(row.detail).not.toContain(slug);
      expect(row.detail).not.toContain("secret-token");
    }
  });

  it("can't be found by slug", async () => {
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/share/2", slug, sealed: true });
    const res = await body<Link>(await api(h, s.keyA, "GET", `/v1/links/by-slug/${slug}`));
    expect(res.slug).toBeNull();
    expect(res.url).toBeNull();
  });
});

describe("batch", () => {
  it("creates up to 20 links and reports each result", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links/batch", {
      links: [{ url: "https://example.com/1" }, { url: "https://evil.com/" }, { url: "https://example.com/2", slug: "two" }, { nope: 1 }],
    });
    expect(res.status).toBe(200);
    const { results } = await body<{ results: { status: number }[] }>(res);
    expect(results.map((r) => r.status)).toEqual([201, 403, 201, 400]);
    expect(h.rlHeavy.calls).toBe(1);
  });

  it("shows sealed links in batch results only in the limited view", async () => {
    const slug = "b7m2p9q4x8r3t6w2y5z8a3b6c9";
    const res = await api(h, s.keyA, "POST", "/v1/links/batch", { links: [{ url: "https://example.com/share/batch-secret", slug, sealed: true }] });
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ results: [{ status: 201, link: { sealed: true, slug: null, short_url: null, url: null } }] });
    expect(text).not.toContain(slug);
    expect(text).not.toContain("batch-secret");
  });

  it("keeps earlier items and marks the rest retryable when D1 fails part-way", async () => {
    let batches = 0;
    const flaky = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async <T>(stmts: D1PreparedStatement[]) => {
        if (++batches > 1) throw new Error("D1 went away");
        return env.DB.batch<T>(stmts);
      },
    } as unknown as D1Database;
    const res = await call(h, "POST", `https://${API}/v1/links/batch`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { links: [{ url: "https://example.com/1" }, { url: "https://example.com/2" }, { url: "https://example.com/3" }] },
      env: { DB: flaky },
    });
    expect(res.status).toBe(200);
    const { results } = await body<{ results: { status: number }[] }>(res);
    expect(results.map((r) => r.status)).toEqual([201, 503, 503]);
  });

  it("creates its links in order, so the first of two asking for one slug gets it", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links/batch", {
      links: [{ url: "https://example.com/first", slug: "same" }, { url: "https://example.com/second", slug: "same" }, { url: "https://example.com/third" }],
    });
    const { results } = await body<{ results: { status: number; link?: { url: string } }[] }>(res);
    expect(results.map((r) => r.status)).toEqual([201, 409, 201]);
    expect(results[0]?.link?.url).toBe("https://example.com/first");
  });

  it("refuses empty and oversized batches", async () => {
    expect((await api(h, s.keyA, "POST", "/v1/links/batch", { links: [] })).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => ({ url: `https://example.com/${i}` }));
    expect((await api(h, s.keyA, "POST", "/v1/links/batch", { links: many })).status).toBe(400);
  });
});

describe("reading links", () => {
  it("lists newest first, page by page, filtered by origin", async () => {
    for (let i = 0; i < 3; i++) {
      h.clock.now = T0 + i * 1000;
      await api(h, s.keyA, "POST", "/v1/links", { url: `https://example.com/${i}` });
    }
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://x.example.org/" });
    await api(h, s.keyB, "POST", "/v1/links", { url: "https://example.com/beta" });

    const p1 = await body<{ links: Link[]; next_cursor: string | null }>(await api(h, s.keyA, "GET", "/v1/links?limit=2&origin=https://example.com"));
    expect(p1.links.map((l) => l.url)).toEqual(["https://example.com/2", "https://example.com/1"]);
    expect(p1.next_cursor).not.toBeNull();
    const p2 = await body<{ links: Link[]; next_cursor: string | null }>(
      await api(h, s.keyA, "GET", `/v1/links?limit=2&origin=https://example.com&cursor=${encodeURIComponent(p1.next_cursor!)}`),
    );
    expect(p2.links.map((l) => l.url)).toEqual(["https://example.com/0"]);
    expect(p2.next_cursor).toBeNull();

    const all = await body<{ links: Link[] }>(await api(h, s.keyA, "GET", "/v1/links"));
    expect(all.links).toHaveLength(4);
    expect((await api(h, s.keyA, "GET", "/v1/links?cursor=garbage")).status).toBe(400);
  });

  it("hides other apps' links", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/mine", slug: "mine" }));
    expect((await api(h, s.keyB, "GET", `/v1/links/${a.id}`)).status).toBe(404);
    expect((await api(h, s.keyB, "PATCH", `/v1/links/${a.id}`, { note: "x" })).status).toBe(404);
    expect((await api(h, s.keyB, "DELETE", `/v1/links/${a.id}`)).status).toBe(404);
    expect((await api(h, s.keyB, "GET", "/v1/links/by-slug/mine")).status).toBe(404);
    expect((await body<{ links: Link[] }>(await api(h, s.keyB, "GET", "/v1/links"))).links).toHaveLength(0);
  });
});

describe("changing links", () => {
  it("updates the URL, expiry and note", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/v1", slug: "doc" }));
    const res = await api(h, s.keyA, "PATCH", `/v1/links/${a.id}`, { url: "https://example.com/v2", note: "moved" });
    expect(res.status).toBe(200);
    expect(await body<Link>(res)).toMatchObject({ url: "https://example.com/v2", note: "moved", slug: "doc" });
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${a.id}`, { url: "https://evil.com/" })).status).toBe(403);
  });

  it("refuses an edit that races another", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/v1", slug: "racy" }));
    const db = hookedD1(env.DB, async () => {
      await env.DB.prepare("UPDATE links SET version = version + 1, note = 'other' WHERE id = ?").bind(a.id).run();
    });
    const res = await call(h, "PATCH", `https://${API}/v1/links/${a.id}`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { note: "mine" }, env: { DB: db } });
    expect(res.status).toBe(409);
    expect((await body(res)).code).toBe("edit_conflict");
  });

  it("refuses to move a permanent generated link onto a URL that already has one", async () => {
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/taken" });
    const b = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/free" }));
    const res = await api(h, s.keyA, "PATCH", `/v1/links/${b.id}`, { url: "https://example.com/taken" });
    expect(res.status).toBe(409);
    expect((await body(res)).code).toBe("url_taken");
  });

  it("deletes links, retiring the path for everyone but the same app", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/gone", slug: "gone" }));
    const res = await api(h, s.keyA, "DELETE", `/v1/links/${a.id}`);
    expect(res.status).toBe(204);
    expect((await call(h, "GET", `https://${SHORT}/a/gone`)).status).toBe(404);
    expect((await api(h, s.keyA, "GET", `/v1/links/${a.id}`)).status).toBe(404);
    const again = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/back", slug: "gone" });
    expect(again.status).toBe(201);
  });

  it("never reuses a deleted generated slug", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/once" }));
    await api(h, s.keyA, "DELETE", `/v1/links/${a.id}`);
    const row = await env.DB.prepare("SELECT retired_at FROM paths WHERE path = ?").bind(a.slug).first<{ retired_at: number }>();
    expect(row?.retired_at).toBe(T0);
  });

  it("leaves root slugs to administrators", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO paths (path, kind, app_id) VALUES ('rootx', 'root', 'alpha')"),
      env.DB.prepare(
        "INSERT INTO links (id, path, app_id, kind, url, origin, created_by, updated_by, created_at, updated_at) VALUES ('lnk_rootrootroot', 'rootx', 'alpha', 'root', 'https://example.com/r', 'https://example.com', 'admin:x', 'admin:x', ?, ?)",
      ).bind(T0, T0),
    ]);
    expect((await api(h, s.keyA, "PATCH", "/v1/links/lnk_rootrootroot", { note: "x" })).status).toBe(403);
    expect((await api(h, s.keyA, "DELETE", "/v1/links/lnk_rootrootroot")).status).toBe(403);
  });
});

describe("rewrite-origin", () => {
  it("moves links from one allowed origin to another, page by page", async () => {
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://old.example.org/a?x=1" });
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://old.example.org/b", slug: "b" });
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/stay" });
    const res = await api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: "https://old.example.org", to: "https://new.example.org" });
    expect(res.status).toBe(200);
    const out = await body<{ updated: number; skipped: unknown[]; next: string | null }>(res);
    expect(out.updated).toBe(2);
    expect(out.next).toBeNull();
    const list = await body<{ links: Link[] }>(await api(h, s.keyA, "GET", "/v1/links?origin=https://new.example.org"));
    expect(list.links.map((l) => String(l.url)).sort((a, b) => a.localeCompare(b))).toEqual(["https://new.example.org/a?x=1", "https://new.example.org/b"]);
  });

  it("refuses origins outside the key's hosts", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: "https://example.com", to: "https://evil.com" });
    expect(res.status).toBe(403);
    expect((await api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: "https://example.com/x", to: "https://example.com" })).status).toBe(400);
  });
});

describe("stats", () => {
  it("validates its parameters even when analytics are off", async () => {
    expect((await api(h, s.keyB, "GET", "/v1/stats?from=yesterday")).status).toBe(400);
    expect((await api(h, s.keyB, "GET", "/v1/stats?bots=yes")).status).toBe(400);
  });

  it("says when analytics are off, and when they aren't configured", async () => {
    expect(await body(await api(h, s.keyB, "GET", "/v1/stats"))).toEqual({ analytics: false });
    expect((await api(h, s.keyA, "GET", "/v1/stats")).status).toBe(503);
  });

  it("queries Analytics Engine with bound parameters", async () => {
    const queries: { sql: string; params: Record<string, unknown> }[] = [];
    const fake = {
      async query(q: { query: string; params?: Record<string, unknown> }) {
        queries.push({ sql: q.query, params: q.params ?? {} });
        return { data: [], meta: [], rows: 0 };
      },
    };
    const res = await call(h, "GET", `https://${API}/v1/stats?from=2026-11-20&to=2026-11-30`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      env: { VISITS_SQL: fake as unknown as AnalyticsSQLBinding },
    });
    expect(res.status).toBe(200);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.sql).toContain("kisa_visits");
      expect(q.sql).not.toContain("alpha");
      expect(q.params.app).toBe("alpha");
    }
    expect((await api(h, s.keyA, "GET", "/v1/stats?from=2020-01-01")).status).toBe(400);
  });
});
