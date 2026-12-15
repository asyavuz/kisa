// Runs against a real Kısa API, such as `wrangler dev`, when KISA_BASE_URL and
// KISA_API_KEY are both set. With KISA_INTEGRATION_REQUIRED=1, as in CI, a
// missing setting fails the run instead of skipping it. The key's app must allow example.com and
// *.example.org, with analytics off. Each run uses its own random slugs and
// URLs, so runs can repeat against the same database.
//
// Batch, rewrite-origin and stats count against the heavy rate limit (10 a
// minute per key); this file makes three such calls per run.

import { beforeAll, describe, expect, it } from "vitest";
import { KisaClient, KisaError, type Link } from "../src/index.js";

const baseUrl = process.env.KISA_BASE_URL ?? "";
const apiKey = process.env.KISA_API_KEY ?? "";
if (process.env.KISA_INTEGRATION_REQUIRED === "1" && (baseUrl === "" || apiKey === "")) {
  throw new Error("KISA_INTEGRATION_REQUIRED is set, but KISA_BASE_URL or KISA_API_KEY is not");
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

/** Lower-case base32, like a share slug. */
function randomSlug(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => alphabet[b % 32]).join("");
}

describe.skipIf(baseUrl === "" || apiKey === "")("integration: a running Kısa API", () => {
  const run = randomSlug(10);
  const url = (path: string): string => `https://example.com/kisa-client-it/${run}/${path}`;
  let client: KisaClient;
  let prefix: string;
  let generated: Link;
  let chosen: Link;

  beforeAll(() => {
    client = new KisaClient({ baseUrl, apiKey });
  });

  it("me() describes the key and its app", async () => {
    const me = await client.me();
    expect(me.app.analytics).toBe(false);
    expect(me.key.allowed_hosts).toEqual(expect.arrayContaining(["example.com", "*.example.org"]));
    expect(me.app.prefix).toMatch(/^[a-z0-9]{1,4}$/);
    prefix = me.app.prefix;
  });

  it("creates a generated link, and returns the same one again", async () => {
    const first = await client.createLink({ url: url("generated") });
    expect(first.created).toBe(true);
    expect(first.link).toMatchObject({ kind: "generated", sealed: false, url: url("generated"), origin: "https://example.com", expires_at: null });
    expect(first.link.slug).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{7}$/);
    expect(first.link.short_url).toMatch(new RegExp(`^https://[^/]+/${first.link.slug ?? ""}$`));
    generated = first.link;

    const again = await client.createLink({ url: url("generated") });
    expect(again.created).toBe(false);
    expect(again.link.id).toBe(generated.id);
  });

  it("creates a chosen link, and returns the same one again", async () => {
    const slug = `It-${run}`;
    const first = await client.createLink({ url: url("chosen"), slug, note: "integration test" });
    expect(first.created).toBe(true);
    expect(first.link).toMatchObject({ kind: "chosen", slug: slug.toLowerCase(), url: url("chosen"), note: "integration test" });
    expect(first.link.short_url).toMatch(new RegExp(`^https://[^/]+/${prefix}/${slug.toLowerCase()}$`));
    chosen = first.link;

    const again = await client.createLink({ url: url("chosen"), slug: slug.toUpperCase() });
    expect(again.created).toBe(false);
    expect(again.link.id).toBe(chosen.id);
    expect(again.link.note).toBe("integration test");
  });

  it("refuses a taken slug with slug_taken and the existing link", async () => {
    const err = await failure(client.createLink({ url: url("elsewhere"), slug: `it-${run}` }));
    expect([err.status, err.code]).toEqual([409, "slug_taken"]);
    expect(err.link?.id).toBe(chosen.id);
  });

  it("refuses a host outside the key's allowed hosts", async () => {
    const err = await failure(client.createLink({ url: "https://evil.com/" }));
    expect([err.status, err.code, err.retryAfter]).toEqual([403, "host_not_allowed", null]);
    expect(err.problem).toMatchObject({ type: "about:blank", status: 403, code: "host_not_allowed" });
  });

  it("shows a sealed link's slug and URL only when creating it", async () => {
    const slug = randomSlug(26);
    const created = await client.createLink({ url: url("sealed"), slug, sealed: true });
    expect(created.created).toBe(true);
    expect(created.link).toMatchObject({ sealed: true, slug, url: url("sealed") });
    expect(created.link.short_url).toMatch(new RegExp(`/${prefix}/${slug}$`));

    const read = await client.getLink(created.link.id);
    expect(read).toMatchObject({ id: created.link.id, sealed: true, slug: null, short_url: null, url: null, origin: "https://example.com" });
  });

  it("creates links in a batch, each with its own result", async () => {
    const results = await client.createLinks([{ url: url("batch") }, { url: "https://evil.com/batch" }]);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ status: 201, link: { url: url("batch") } });
    expect(results[1]).toMatchObject({ status: 403, error: { code: "host_not_allowed" } });
  });

  it("gets a link by ID and by slug", async () => {
    expect(await client.getLink(chosen.id)).toEqual(chosen);
    expect(await client.getLinkBySlug(`IT-${run}`)).toEqual(chosen);
    const err = await failure(client.getLinkBySlug(`missing-${run}`));
    expect([err.status, err.code]).toEqual([404, "not_found"]);
  });

  it("lists links a page at a time, and iterates over them", async () => {
    const page = await client.listLinks({ limit: 1 });
    expect(page.links).toHaveLength(1);
    expect(typeof page.next_cursor).toBe("string");
    const next = await client.listLinks({ limit: 1, cursor: page.next_cursor });
    expect(next.links[0]?.id).not.toBe(page.links[0]?.id);

    const byOrigin = await client.listLinks({ origin: "https://example.com", limit: 200 });
    expect(byOrigin.links.every((l) => l.origin === "https://example.com")).toBe(true);

    // Newest first, so this run's links come early: stop once both are seen.
    const wanted = new Set([generated.id, chosen.id]);
    let seen = 0;
    for await (const link of client.links({ limit: 2 })) {
      seen++;
      wanted.delete(link.id);
      if (wanted.size === 0) break;
    }
    expect(wanted.size).toBe(0);
    expect(seen).toBeGreaterThanOrEqual(2);
  });

  it("updates only the fields sent, and null clears them", async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString();
    const changed = await client.updateLink(chosen.id, { note: "changed", expires_at: expires });
    expect(changed).toMatchObject({ id: chosen.id, url: url("chosen"), note: "changed", expires_at: expires });

    const cleared = await client.updateLink(chosen.id, { note: null, expires_at: null });
    expect(cleared).toMatchObject({ id: chosen.id, url: url("chosen"), note: null, expires_at: null });

    const moved = await client.updateLink(chosen.id, { url: url("chosen-moved") });
    expect(moved).toMatchObject({ url: url("chosen-moved"), note: null });
  });

  it("rewrites every link from one origin to another", async () => {
    const a = await client.createLink({ url: `https://old.example.org/kisa-client-it/${run}/a?q=1#f` });
    const b = await client.createLink({ url: `https://old.example.org/kisa-client-it/${run}/b` });
    expect(a.created && b.created).toBe(true);

    const out = await client.rewriteOriginAll({ from: "https://old.example.org", to: "https://new.example.org" });
    expect(out.updated).toBeGreaterThanOrEqual(2);
    expect(out.skipped.map((s) => s.id)).not.toContain(a.link.id);

    expect(await client.getLink(a.link.id)).toMatchObject({ url: `https://new.example.org/kisa-client-it/${run}/a?q=1#f`, origin: "https://new.example.org" });
    expect(await client.getLink(b.link.id)).toMatchObject({ url: `https://new.example.org/kisa-client-it/${run}/b`, origin: "https://new.example.org" });
  });

  it("deletes a link; deleting it again is not_found", async () => {
    await expect(client.deleteLink(generated.id)).resolves.toBeUndefined();
    const read = await failure(client.getLink(generated.id));
    expect([read.status, read.code]).toEqual([404, "not_found"]);
    const again = await failure(client.deleteLink(generated.id));
    expect([again.status, again.code]).toEqual([404, "not_found"]);
  });

  it("stats() answers { analytics: false } when analytics are off", async () => {
    expect(await client.stats()).toEqual({ analytics: false });
  });
});
