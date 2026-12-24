// Destinations per device: a link's own, and the store pages of mobile apps. See docs/decisions.md
// §2 ("Device destinations"), and §4 for the API.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLink } from "../src/core/links";
import { checkDestination } from "../src/lib/urls";
import { base64UrlDecode } from "../src/lib/encoding";
import { visitorPlatform } from "../src/lib/ua";
import { admin, api, API, body, bulkLinks, call, harness, hookedD1, meteredD1, resetDb, seed, SHORT, T0, type Harness, type Seed } from "./helpers";

const OWNER = "owner@example.com";
const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1",
  pixel: "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  tablet: "Mozilla/5.0 (Linux; Android 15; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
  windowsPhone: "Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/52.0 Mobile Safari/537.36 Edge/15.15063 like iPhone",
  googlebot: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36 (compatible; Googlebot/2.1)",
  preview: "WhatsApp/2.24 iPhone",
};

const WEB = "https://example.com/web";
const IOS = "https://example.com/ios";
const DROID = "https://example.com/android";
const STORE = "https://apps.apple.com/app/id1";
const PLAY = "https://play.google.com/store/apps/details?id=com.example";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

interface Link {
  id: string;
  short_url: string;
  url: string | null;
  ios_url: string | null;
  android_url: string | null;
}

async function make(json: Record<string, unknown>, key = s.keyA): Promise<Link> {
  const res = await api(h, key, "POST", "/v1/links", json);
  expect(res.status, await res.clone().text()).toBe(201);
  return body<Link>(res);
}

async function goes(url: string, ua: string | null, method = "GET"): Promise<string | null> {
  const res = await call(h, method, url, { headers: ua === null ? {} : { "user-agent": ua } });
  return res.headers.get("location");
}

async function mobile(json: Record<string, unknown>, app = "alpha"): Promise<void> {
  const res = await admin(h, OWNER, "POST", `/api/apps/${app}/mobile`, { json });
  expect(res.status, await res.clone().text()).toBe(200);
  h.clock.now += 1;
}

const iosApp = (n: string, patterns: string[], store_url: string | null): Record<string, unknown> => ({ platform: "ios", identifier: `ABCDE12345.com.example.${n}`, patterns, store_url });
const PRINT = "AB".repeat(32);
const droidApp = (patterns: string[], store_url: string | null): Record<string, unknown> => ({ platform: "android", identifier: "com.example.droid", fingerprints: [PRINT], patterns, store_url });

async function audit(action: string): Promise<Record<string, unknown>[]> {
  const { results } = await env.DB.prepare("SELECT detail FROM audit_log WHERE action = ? ORDER BY id").bind(action).all<{ detail: string }>();
  return results.map((r) => JSON.parse(r.detail) as Record<string, unknown>);
}

describe("telling phones apart", () => {
  it.each([
    ["iphone", "ios"],
    ["ipad", "ios"],
    ["pixel", "android"],
    ["tablet", "android"],
    ["mac", null],
    ["windowsPhone", null],
    ["googlebot", null],
    ["preview", null],
  ] as const)("reads %s as %s", (name, platform) => {
    expect(visitorPlatform(UA[name])).toBe(platform);
  });
});

describe("a link's own destinations", () => {
  it("send each phone to its own, and everyone else to url", async () => {
    const l = await make({ url: WEB, ios_url: IOS, android_url: DROID });
    expect(l).toMatchObject({ url: WEB, ios_url: IOS, android_url: DROID });
    for (const ua of [UA.iphone, UA.ipad]) expect(await goes(l.short_url, ua)).toBe(IOS);
    for (const ua of [UA.pixel, UA.tablet]) expect(await goes(l.short_url, ua)).toBe(DROID);
    for (const ua of [UA.mac, UA.windowsPhone, UA.googlebot, UA.preview, null]) expect(await goes(l.short_url, ua)).toBe(WEB);
    expect(await goes(l.short_url, UA.iphone, "HEAD")).toBe(IOS);
    expect(h.visits.points[0]).toMatchObject({ indexes: [l.id] });
  });

  it("fall back to url for a phone that has none", async () => {
    const l = await make({ url: WEB, ios_url: IOS });
    expect(l.android_url).toBeNull();
    expect(await goes(l.short_url, UA.pixel)).toBe(WEB);
  });
});

describe("store pages", () => {
  it("catch phones on matching slugs, whatever the case of the request", async () => {
    await mobile(iosApp("one", ["?????"], STORE));
    await mobile(droidApp(["p-??"], PLAY));
    await make({ url: WEB, slug: "ab3de" });
    await make({ url: WEB, slug: "p-01" });
    const at = (slug: string) => `https://${SHORT}/a/${slug}`;
    expect(await goes(at("ab3de"), UA.iphone)).toBe(STORE);
    expect(await goes(at("AB3DE/"), UA.iphone)).toBe(STORE);
    expect(await goes(at("ab3de"), UA.pixel)).toBe(WEB);
    expect(await goes(at("ab3de"), UA.mac)).toBe(WEB);
    expect(await goes(at("p-01"), UA.pixel)).toBe(PLAY);
    expect(await goes(at("p-01"), UA.iphone)).toBe(WEB);
  });

  it("give way to the link's own destination", async () => {
    await mobile(iosApp("one", ["?????"], STORE));
    const l = await make({ url: WEB, slug: "ab3de", ios_url: IOS });
    expect(await goes(l.short_url, UA.iphone)).toBe(IOS);
  });

  it("come from the oldest matching app that has one", async () => {
    await mobile(iosApp("none", ["?????"], null));
    await mobile(iosApp("other", ["zzzzz"], "https://example.com/other"));
    await mobile(iosApp("newer", ["?????"], "https://example.com/newer"));
    await mobile(iosApp("older", ["ab???"], STORE));
    // The older one was added last and sorts last by its identifier: only its age puts it first.
    await env.DB.prepare("UPDATE mobile_apps SET created_at = 1 WHERE identifier LIKE '%.older'").run();
    const l = await make({ url: WEB, slug: "ab3de" });
    expect(await goes(l.short_url, UA.iphone)).toBe(STORE);
  });

  it("leave generated, root, expired and other apps' links alone", async () => {
    await mobile(iosApp("one", ["???????", "?????"], STORE));
    const generated = await make({ url: WEB });
    const expired = await make({ url: WEB, slug: "ab3de", expires_at: new Date(T0 + 3_600_000).toISOString() });
    const beta = await make({ url: WEB, slug: "ab3de" }, s.keyB);
    await admin(h, OWNER, "POST", "/api/apps/alpha/links", { json: { url: WEB, slug: "rooty", root: true } });
    for (const url of [generated.short_url, beta.short_url, `https://${SHORT}/rooty`]) expect(await goes(url, UA.iphone), url).toBe(WEB);
    h.clock.now = T0 + 3_600_001;
    expect((await call(h, "GET", expired.short_url, { headers: { "user-agent": UA.iphone } })).status).toBe(404);
  });

  it("are checked, edited, cleared, shown and audited like any destination", async () => {
    for (const bad of ["javascript:alert(1)", "itms-apps://x", `https://${SHORT}/a`, "https://1.2.3.4/", `https://example.com/${"a".repeat(2048)}`]) {
      expect((await admin(h, OWNER, "POST", "/api/apps/alpha/mobile", { json: iosApp("one", ["?????"], bad) })).status, bad).toBe(400);
    }
    await mobile(iosApp("one", ["?????"], STORE));
    const row = await env.DB.prepare("SELECT id FROM mobile_apps").first<{ id: string }>();
    expect(await (await admin(h, OWNER, "GET", "/apps/alpha/settings")).text()).toContain(STORE);
    const path = `/api/apps/alpha/mobile/${row?.id ?? ""}`;
    expect((await admin(h, OWNER, "PATCH", path, { json: { patterns: ["??????"] } })).status).toBe(200);
    expect((await env.DB.prepare("SELECT store_url FROM mobile_apps").first<{ store_url: string }>())?.store_url).toBe(STORE);
    expect((await admin(h, OWNER, "PATCH", path, { json: { store_url: null } })).status).toBe(200);
    expect((await env.DB.prepare("SELECT store_url FROM mobile_apps").first<{ store_url: string | null }>())?.store_url).toBeNull();
    expect((await audit("mobile.add"))[0]?.store_url).toBe(STORE);
  });
});

describe("device destinations through the API", () => {
  it("are each checked, their shape before any host", async () => {
    const post = (json: Record<string, unknown>) => api(h, s.keyA, "POST", "/v1/links", json);
    for (const field of ["ios_url", "android_url"]) {
      const malformed = await post({ url: "https://evil.com/", [field]: "not-a-url" });
      expect(malformed.status).toBe(400);
      expect((await body<{ detail: string }>(malformed)).detail).toContain(field);
      const elsewhere = await post({ url: WEB, [field]: STORE });
      expect(elsewhere.status).toBe(403);
      expect(await body(elsewhere)).toMatchObject({ code: "host_not_allowed", detail: expect.stringContaining(field) as string });
      expect((await post({ url: WEB, [field]: 7 })).status).toBe(400);
    }
    expect((await post({ ios_url: IOS })).status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM links").first("n")).toBe(0);
  });

  it("are part of what makes two links the same", async () => {
    const plain = await make({ url: WEB });
    const phone = await make({ url: WEB, ios_url: IOS });
    const both = await make({ url: WEB, ios_url: IOS, android_url: DROID });
    expect(new Set([plain.id, phone.id, both.id]).size).toBe(3);
    const again = await api(h, s.keyA, "POST", "/v1/links", { url: WEB, ios_url: IOS, android_url: null });
    expect(again.status).toBe(200);
    expect((await body<Link>(again)).id).toBe(phone.id);

    await make({ url: WEB, slug: "ab3de", ios_url: IOS });
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: WEB, slug: "ab3de", ios_url: IOS })).status).toBe(200);
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: WEB, slug: "ab3de" })).status).toBe(409);
  });

  it("are looked up by all three, not by reading every link to the same url", async () => {
    await bulkLinks(500);
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = on"),
      env.DB.prepare("UPDATE paths SET kind = 'generated'"),
      env.DB.prepare("UPDATE links SET kind = 'generated', url = ?, ios_url = 'https://example.com/i' || id, ios_origin = 'https://example.com'").bind(WEB),
    ]);
    const meter = { rowsRead: 0 };
    const res = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { url: WEB, ios_url: IOS }, env: { DB: meteredD1(env.DB, meter) } });
    expect(res.status).toBe(201);
    expect(meter.rowsRead).toBeLessThan(100);
  });

  it("find the winner of a race to the same link, not one that differs in a phone's URL", async () => {
    const dest = (raw: string) => {
      const d = checkDestination(raw, new Set(), null);
      if (!d.ok) throw new Error(raw);
      return d.value;
    };
    const input = { dest: dest(WEB), ios: dest(IOS), android: null, kind: "generated" as const, path: null, expiresAt: null, note: null, sealed: false };
    const plain = await make({ url: WEB });
    let winner = "";
    h.env.DB = hookedD1(env.DB, async () => {
      h.env.DB = env.DB;
      const won = await createLink(h.db(), s.owner.actor, "alpha", input, T0);
      if (won.kind === "created") winner = won.row.id;
    });
    const out = await createLink(h.db(), s.owner.actor, "alpha", input, T0);
    expect(out.kind).toBe("existing");
    expect(winner).not.toBe("");
    expect(out.kind === "existing" && out.row.id).toBe(winner);
    expect(winner).not.toBe(plain.id);
  });

  it("change with PATCH, clear with null, and keep one permanent link per set", async () => {
    const plain = await make({ url: WEB });
    const phone = await make({ url: WEB, ios_url: IOS });
    const patch = (json: Record<string, unknown>) => api(h, s.keyA, "PATCH", `/v1/links/${phone.id}`, json);
    const taken = await patch({ ios_url: null });
    expect(taken.status).toBe(409);
    expect((await body<{ code: string }>(taken)).code).toBe("url_taken");
    expect(await body(await patch({ note: "x" }))).toMatchObject({ ios_url: IOS, android_url: null });
    expect(await body(await patch({ android_url: DROID, ios_url: null }))).toMatchObject({ url: WEB, ios_url: null, android_url: DROID });
    expect((await patch({ android_url: STORE })).status).toBe(403);
    expect(await goes(phone.short_url, UA.iphone)).toBe(WEB);
    expect((await audit("link.update")).at(-1)).toMatchObject({ before: { ios_url: IOS }, after: { android_url: DROID } });
    expect(plain.id).not.toBe(phone.id);
  });

  it("can't be undone by a key that may not link there", async () => {
    await admin(h, OWNER, "POST", "/api/apps/alpha/links", { json: { url: WEB, slug: "ab3de", ios_url: STORE } });
    const { id } = await body<Link>(await api(h, s.keyA, "GET", "/v1/links/by-slug/ab3de"));
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${id}`, { ios_url: null })).status).toBe(403);
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${id}`, { ios_url: IOS })).status).toBe(403);
    expect((await api(h, s.keyA, "DELETE", `/v1/links/${id}`)).status).toBe(403);
    // Nor ended by an expiry, which would do what the refused delete does.
    const soon = new Date(T0 + 61_000).toISOString();
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${id}`, { expires_at: soon })).status).toBe(403);
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${id}`, { note: "fine", expires_at: null })).status).toBe(200);
    expect(await env.DB.prepare("SELECT expires_at FROM links WHERE id = ?").bind(id).first("expires_at")).toBeNull();
    expect(await goes(`https://${SHORT}/a/ab3de`, UA.iphone)).toBe(STORE);
  });

  it("fit a full batch at their longest", async () => {
    const long = (n: number, what: string) => `https://example.com/${what}${n}/`.padEnd(2048, "x");
    const links = Array.from({ length: 20 }, (_, n) => ({ url: long(n, "w"), ios_url: long(n, "i"), android_url: long(n, "a"), note: "n".repeat(500) }));
    const res = await api(h, s.keyA, "POST", "/v1/links/batch", { links });
    expect(res.status).toBe(200);
    expect((await body<{ results: { status: number }[] }>(res)).results.map((r) => r.status)).toEqual(Array.from({ length: 20 }, () => 201));
  });
});

describe("an expiry and device destinations", () => {
  it("can change when the key may link to every one of them", async () => {
    const { id } = await make({ url: WEB, ios_url: IOS, android_url: DROID });
    const soon = new Date(T0 + 61_000).toISOString();
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${id}`, { expires_at: soon })).status).toBe(200);
  });
});

describe("rewrite-origin and device destinations", () => {
  const OLD = "https://old.example.org";
  const NEW = "https://new.example.org";
  const rewrite = (after: string | null = null) => api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: OLD, to: NEW, after });

  it("moves every URL on the origin, and only those", async () => {
    const all = await make({ url: `${OLD}/w`, ios_url: `${OLD}/i?q=${OLD}/`, android_url: `${OLD}/a#x` });
    const phone = await make({ url: WEB, android_url: `${OLD}/only` });
    const other = await make({ url: WEB, ios_url: `${OLD}/x`, slug: "third" });
    const none = await make({ url: WEB, ios_url: IOS });
    expect(await body(await rewrite())).toEqual({ updated: 3, skipped: [], next: null });
    const get = async (l: Link) => body<Link>(await api(h, s.keyA, "GET", `/v1/links/${l.id}`));
    expect(await get(all)).toMatchObject({ url: `${NEW}/w`, origin: NEW, ios_url: `${NEW}/i?q=${OLD}/`, android_url: `${NEW}/a#x` });
    expect(await get(phone)).toMatchObject({ url: WEB, origin: "https://example.com", ios_url: null, android_url: `${NEW}/only` });
    expect(await get(none)).toMatchObject({ url: WEB, ios_url: IOS });
    expect(new Set((await audit("links.rewrite"))[0]?.ids as string[])).toEqual(new Set([all.id, phone.id, other.id]));
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM links WHERE updated_by LIKE 'rewrite:%'").first("n")).toBe(0);
    expect(await body(await rewrite())).toEqual({ updated: 0, skipped: [], next: null });
  });

  it("skips a link whole when one URL can't move, and says why", async () => {
    const room = 2048 - `${OLD}/`.length;
    const longer = "https://much-longer-name.example.org";
    const long = await make({ url: `${OLD}/short`, ios_url: `${OLD}/${"x".repeat(room)}` });
    await make({ url: WEB, ios_url: `${longer}/same` });
    const taken = await make({ url: WEB, ios_url: `${OLD}/same` });
    const res = await api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: OLD, to: longer });
    const { updated, skipped } = await body<{ updated: number; skipped: { id: string; reason: string }[] }>(res);
    expect(updated).toBe(0);
    expect(new Map(skipped.map((x) => [x.id, x.reason]))).toEqual(new Map([[long.id, "too_long"], [taken.id, "url_taken"]]));
    expect(await body(await api(h, s.keyA, "GET", `/v1/links/${long.id}`))).toMatchObject({ url: `${OLD}/short` });
  });

  it("pages over the three together, each link once", async () => {
    await bulkLinks(450);
    // Every link on the old origin by one URL, two or all three.
    await env.DB.prepare(
      `UPDATE links SET
         url = CASE WHEN rowid % 3 = 0 THEN 'https://old.example.org/w' || id ELSE url END, origin = CASE WHEN rowid % 3 = 0 THEN 'https://old.example.org' ELSE origin END,
         ios_url = CASE WHEN rowid % 3 <> 2 THEN 'https://old.example.org/i' || id END, ios_origin = CASE WHEN rowid % 3 <> 2 THEN 'https://old.example.org' END,
         android_url = 'https://old.example.org/a' || id, android_origin = 'https://old.example.org'`,
    ).run();
    let after: string | null = null;
    const moved: number[] = [];
    for (let i = 0; i < 4; i++) {
      const page: { updated: number; next: string | null } = await body(await rewrite(after));
      moved.push(page.updated);
      after = page.next;
      if (after === null) break;
    }
    expect(moved).toEqual([200, 200, 50]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM links WHERE url LIKE '%old.%' OR ios_url LIKE '%old.%' OR android_url LIKE '%old.%'").first("n")).toBe(0);
  });

  it.each(["ios", "android"])("reads a few rows to move one %s URL in a large app", async (device) => {
    await bulkLinks(1500);
    const last = await env.DB.prepare("SELECT MAX(id) AS id FROM links").first<{ id: string }>();
    const sql = device === "ios" ? "UPDATE links SET ios_url = ?, ios_origin = ? WHERE id = ?" : "UPDATE links SET android_url = ?, android_origin = ? WHERE id = ?";
    await env.DB.prepare(sql).bind(`${OLD}/x`, OLD, last?.id).run();
    const meter = { rowsRead: 0 };
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: OLD, to: NEW },
      env: { DB: meteredD1(env.DB, meter) },
    });
    expect(await body(res)).toEqual({ updated: 1, skipped: [], next: null });
    expect(meter.rowsRead).toBeLessThan(200);
  });

  it("reads a few rows to move one URL to an origin that most links are on already", async () => {
    await bulkLinks(1500);
    const { origin } = (await env.DB.prepare("SELECT origin, COUNT(*) AS n FROM links GROUP BY origin").first<{ origin: string; n: number }>()) ?? { origin: "" };
    await env.DB.prepare("UPDATE links SET ios_url = ?, ios_origin = ? WHERE id = (SELECT MAX(id) FROM links)").bind(`${OLD}/x`, OLD).run();
    const meter = { rowsRead: 0 };
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: OLD, to: origin },
      env: { DB: meteredD1(env.DB, meter) },
    });
    expect(await body(res)).toEqual({ updated: 1, skipped: [], next: null });
    expect(meter.rowsRead).toBeLessThan(200);
  });
});

describe("device destinations in the panel", () => {
  const create = (json: Record<string, unknown>) => admin(h, OWNER, "POST", "/api/apps/alpha/links", { json });
  const idOf = async (res: Response) => ((await body<{ redirect: string }>(res)).redirect.split("/").at(-1) ?? "");

  it("are set, shown, changed and cleared", async () => {
    const id = await idOf(await create({ url: WEB, ios_url: STORE, android_url: PLAY }));
    const page = await (await admin(h, OWNER, "GET", `/links/${id}`)).text();
    expect(page).toContain(STORE);
    expect((await admin(h, OWNER, "PATCH", `/api/links/${id}`, { json: { ios_url: null } })).status).toBe(200);
    expect(await env.DB.prepare("SELECT ios_url, ios_origin, android_url, android_origin FROM links").first()).toEqual({
      ios_url: null, ios_origin: null, android_url: PLAY, android_origin: "https://play.google.com",
    });
    expect((await admin(h, OWNER, "PATCH", `/api/links/${id}`, { json: { android_url: `https://${SHORT}/x` } })).status).toBe(400);
  });

  it("restore with the link, beside a permanent one that differs only there", async () => {
    const id = await idOf(await create({ url: WEB, ios_url: STORE, android_url: PLAY }));
    await admin(h, OWNER, "DELETE", `/api/links/${id}`);
    await create({ url: WEB });
    const entry = await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'link.delete'").first<{ id: number }>();
    expect((await admin(h, OWNER, "POST", `/api/audit/${entry?.id ?? 0}/restore`, { json: {} })).status).toBe(200);
    expect(await env.DB.prepare("SELECT ios_url, ios_origin, android_url, android_origin FROM links WHERE id = ?").bind(id).first()).toEqual({
      ios_url: STORE, ios_origin: "https://apps.apple.com", android_url: PLAY, android_origin: "https://play.google.com",
    });
    expect((await audit("link.restore"))[0]).toMatchObject({ ios_url: STORE, android_url: PLAY });
  });

  it("don't restore to a host that has become Kısa's own, and restore from an entry without them", async () => {
    const id = await idOf(await create({ url: WEB, ios_url: "https://later.example.net/x" }));
    await admin(h, OWNER, "DELETE", `/api/links/${id}`);
    const entry = await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'link.delete'").first<{ id: number }>();
    const path = `/api/audit/${entry?.id ?? 0}/restore`;
    h.env.SHORT_HOST_ALIASES = "later.example.net";
    expect((await admin(h, OWNER, "POST", path, { json: {} })).status).toBe(400);
    await env.DB.prepare("UPDATE audit_log SET detail = json_remove(detail, '$.ios_url') WHERE id = ?").bind(entry?.id).run();
    expect((await admin(h, OWNER, "POST", path, { json: {} })).status).toBe(200);
    expect(await env.DB.prepare("SELECT ios_url FROM links WHERE id = ?").bind(id).first()).toEqual({ ios_url: null });
  });
});

describe("a sealed link's form", () => {
  it("offers to remove a hidden destination, and never takes an empty field for that", async () => {
    const { id } = await make({ url: WEB, ios_url: IOS, slug: "r4nd0m".repeat(5), sealed: true });
    const page = await (await admin(h, OWNER, "GET", `/links/${id}`)).text();
    const field = (name: string) => (page.match(/<input[^>]*>/g) ?? []).find((i) => i.includes(`name="${name}"`)) ?? "";
    expect(field("ios_url")).toContain('value=""');
    expect(field("ios_url")).not.toContain("data-nullable");
    expect(field("clear_ios")).toContain('type="checkbox"');
    expect(field("android_url")).toContain("data-nullable");
    expect(field("clear_android")).toBe("");

    const save = async (json: Record<string, unknown>) => (await admin(h, OWNER, "PATCH", `/api/links/${id}`, { json })).status;
    const now = () => env.DB.prepare("SELECT ios_url FROM links WHERE id = ?").bind(id).first("ios_url");
    expect(await save({ ios_url: "" })).toBe(200);
    expect(await save({ ios_url: DROID, clear_ios: true })).toBe(400);
    expect(await now()).toBe(IOS);
    expect(await save({ clear_ios: true })).toBe(200);
    expect(await now()).toBeNull();
  });
});

describe("leak sweep", () => {
  it("never shows a key or a sealed link's slug and destinations after the create", async () => {
    const slug = "q".repeat(20) + "sealed7";
    const sealed = { url: "https://example.com/hush-web", ios_url: "https://example.com/hush-ios", android_url: "https://example.com/hush-android", slug, sealed: true };
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    const made = await make(sealed);
    expect(made).toMatchObject({ ios_url: sealed.ios_url, android_url: sealed.android_url });
    const id = made.id;
    const again = await make({ url: WEB, slug: "plain" });

    const hash = await env.DB.prepare("SELECT key_hash FROM api_keys WHERE id = ?").bind(s.keyAId).first<string>("key_hash");
    const secrets = [slug, "hush-", s.keyA, s.keyA.slice(18), hash ?? "?"];
    const seen: [string, string][] = [];
    const look = async (what: string, res: Response, status = 200): Promise<void> => {
      expect(res.status, what).toBe(status);
      seen.push([what, `${JSON.stringify([...res.headers])}${await res.text()}`]);
    };
    const key = (method: string, path: string, json?: unknown) => api(h, s.keyA, method, path, json);
    const first = await key("GET", "/v1/links?limit=1");
    const { next_cursor } = await body<{ next_cursor: string }>(first.clone());
    seen.push(["cursor", base64UrlDecode(next_cursor) ?? ""]);
    expect(seen[0]?.[1]).toContain("lnk_");
    await look("list", first);
    await look("list all", await key("GET", "/v1/links"));
    await look("get", await key("GET", `/v1/links/${id}`));
    await look("by-slug", await key("GET", `/v1/links/by-slug/${slug}`));
    await look("conflict", await key("POST", "/v1/links", { ...sealed, ios_url: null }), 409);
    await look("batch", await key("POST", "/v1/links/batch", { links: [sealed, { ...sealed, android_url: null }, { ...sealed, slug: `${slug}2` }] }));
    await look("patch", await key("PATCH", `/v1/links/${id}`, { note: "n", ios_url: "https://example.com/hush-new" }));
    await look("rewrite", await key("POST", "/v1/links/rewrite-origin", { from: "https://example.com", to: "https://x.example.org" }));
    await look("me", await key("GET", "/v1/me"));
    h.env.VISITS_SQL = { query: () => Promise.resolve({ data: [], meta: [], rows: 0 }) } as unknown as AnalyticsSQLBinding;
    await look("stats", await key("GET", "/v1/stats"));
    await look("link stats", await key("GET", `/v1/links/${id}/stats`));
    for (const path of ["/", "/apps/alpha", "/apps/alpha/keys", "/apps/alpha/settings", "/apps/alpha/stats", `/links/${id}`, `/links/${again.id}`, "/admins"]) {
      await look(path, await admin(h, OWNER, "GET", path));
    }
    await look("panel patch", await admin(h, OWNER, "PATCH", `/api/links/${id}`, { json: { android_url: "https://example.com/hush-2" } }));
    const cleared = await admin(h, OWNER, "PATCH", `/api/links/${id}`, { json: { clear_android: true } });
    expect(cleared.status).toBe(200);
    expect(await env.DB.prepare("SELECT android_url, android_origin FROM links WHERE id = ?").bind(id).first()).toEqual({ android_url: null, android_origin: null });
    expect(await env.DB.prepare("SELECT ios_url FROM links WHERE id = ?").bind(id).first("ios_url")).toBe("https://x.example.org/hush-new");
    await look("delete", await key("DELETE", `/v1/links/${id}`), 204);
    await look("/audit", await admin(h, OWNER, "GET", "/audit"));
    for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json", "/robots.txt"]) await look(path, await call(h, "GET", `https://${SHORT}${path}`));
    seen.push(["audit log", JSON.stringify((await env.DB.prepare("SELECT * FROM audit_log").all()).results)]);
    seen.push(["console", JSON.stringify(logged.flatMap((l) => l.mock.calls))]);
    vi.restoreAllMocks();

    for (const [what, text] of seen) for (const secret of secrets) expect(text.includes(secret), `${what} shows ${secret.slice(0, 8)}…`).toBe(false);
    // The sweep looked at real answers, not at refusals.
    expect(seen.find(([what]) => what === `/links/${id}`)?.[1]).toContain("hidden: sealed");
    expect(seen.find(([what]) => what === "audit log")?.[1]).toContain("ios_url_sha256");
  });
});
