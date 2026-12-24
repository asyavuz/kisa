import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ALIAS, api, body, brokenD1, call, harness, resetDb, seed, SHORT, T0, type Harness, type Seed } from "./helpers";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

async function link(key: string, json: Record<string, unknown>): Promise<{ id: string; slug: string; short_url: string }> {
  return body(await api(h, key, "POST", "/v1/links", json));
}

const browser = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  referer: "https://www.news.example.co.uk/story",
};

describe("redirects", () => {
  it("send visitors on with a private, uncached 302 and record the visit", async () => {
    const l = await link(s.keyA, { url: "https://example.com/target?q=1" });
    const res = await call(h, "GET", l.short_url, { headers: browser });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://example.com/target?q=1");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(h.visits.points).toHaveLength(1);
    expect(h.visits.points[0]).toMatchObject({ indexes: [l.id], blobs: ["alpha", "XX", "example.co.uk", "desktop", "safari"] });
  });

  it("match chosen slugs case-insensitively, with or without a trailing slash", async () => {
    await link(s.keyA, { url: "https://example.com/cv", slug: "cv" });
    expect((await call(h, "GET", `https://${SHORT}/A/CV/`)).headers.get("location")).toBe("https://example.com/cv");
  });

  it("work on alias hosts", async () => {
    const l = await link(s.keyA, { url: "https://example.com/alias" });
    expect((await call(h, "GET", `https://${ALIAS}/${l.slug}`)).status).toBe(302);
  });

  it("don't count HEAD requests or apps with analytics off", async () => {
    const a = await link(s.keyA, { url: "https://example.com/head" });
    expect((await call(h, "HEAD", a.short_url)).status).toBe(302);
    const b = await link(s.keyB, { url: "https://example.com/beta" });
    expect((await call(h, "GET", b.short_url)).status).toBe(302);
    expect(h.visits.points).toHaveLength(0);
  });

  it("still redirect when Analytics Engine fails", async () => {
    const l = await link(s.keyA, { url: "https://example.com/x" });
    const failing = { writeDataPoint() { throw new Error("no"); } } as unknown as AnalyticsEngineDataset;
    expect((await call(h, "GET", l.short_url, { env: { VISITS: failing } })).status).toBe(302);
  });

  it("refuse other methods", async () => {
    const l = await link(s.keyA, { url: "https://example.com/x" });
    const res = await call(h, "POST", l.short_url);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });
});

describe("missing links", () => {
  it("give the same 404 for unknown, malformed, expired and deleted links", async () => {
    const expiring = await link(s.keyA, { url: "https://example.com/e", expires_at: new Date(T0 + 3_600_000).toISOString() });
    const deleted = await link(s.keyA, { url: "https://example.com/d" });
    await api(h, s.keyA, "DELETE", `/v1/links/${deleted.id}`);
    h.clock.now = T0 + 3_600_001;
    const urls = [`https://${SHORT}/nothing`, `https://${SHORT}/a/b/c`, `https://${SHORT}/%00`, expiring.short_url, deleted.short_url, `https://${SHORT}/api`];
    const bodies = new Set<string>();
    for (const u of urls) {
      const res = await call(h, "GET", u);
      expect(res.status, u).toBe(404);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("redirect to NOT_FOUND_URL and HOME_URL when set", async () => {
    const env2 = { NOT_FOUND_URL: "https://example.com/404", HOME_URL: "https://example.com/" };
    expect((await call(h, "GET", `https://${SHORT}/nothing`, { env: env2 })).headers.get("location")).toBe("https://example.com/404");
    expect((await call(h, "GET", `https://${SHORT}/`, { env: env2 })).headers.get("location")).toBe("https://example.com/");
  });
});

describe("the short host", () => {
  it("tells crawlers to stay away", async () => {
    const res = await call(h, "GET", `https://${SHORT}/robots.txt`);
    expect(await res.text()).toBe("User-agent: *\nAllow: /.well-known/apple-app-site-association\nAllow: /.well-known/assetlinks.json\nDisallow: /\n");
  });

  it("answers 503 when D1 is down", async () => {
    const res = await call(h, "GET", `https://${SHORT}/abcdefg`, { env: { DB: brokenD1 } });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
  });

  it("redirects http to https", async () => {
    const res = await call(h, "GET", `http://${SHORT}/abc?x=1`);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`https://${SHORT}/abc?x=1`);
  });

  it("is the only thing served on unknown hosts: nothing", async () => {
    expect((await call(h, "GET", "https://elsewhere.example/abc")).status).toBe(404);
  });

  it("serves nothing from the API or admin on the short host", async () => {
    expect((await call(h, "GET", `https://${SHORT}/v1/me`, { headers: { authorization: `Bearer ${s.keyA}` } })).status).toBe(404);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM links").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });
});
