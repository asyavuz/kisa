import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  accessKeys,
  addOwner,
  admin,
  ADMIN,
  api,
  API,
  body,
  call,
  claims,
  harness,
  IDP,
  resetDb,
  seed,
  signJwt,
  SHORT,
  T0,

  type Harness,
} from "./helpers";
import { CSS_PATH, JS_PATH } from "../src/admin/assets";
import { mapSteps, stepOf } from "../src/admin/charts";
import { FIELD, FONTS } from "../src/admin/generated/assets";
import { VERSION } from "../src/version";

let h: Harness;

beforeEach(async () => {
  await resetDb();
  h = await harness();
});

async function token(email: string, extra: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Promise<string> {
  return signJwt(h.keys, claims(email, h.clock.now, extra), header);
}

function page(path: string, tok: string, headers: Record<string, string> = {}): Promise<Response> {
  return call(h, "GET", `https://${ADMIN}${path}`, {
    headers: { "cf-access-jwt-assertion": tok, "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", ...headers },
  });
}

describe("Cloudflare Access verification", () => {
  beforeEach(async () => {
    await addOwner();
  });

  it("lets a valid owner in", async () => {
    const res = await page("/", await token("owner@example.com"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<h1>Apps</h1>");
  });

  it("refuses a request with no token", async () => {
    const res = await call(h, "GET", `https://${ADMIN}/`, { headers: { "sec-fetch-site": "none" } });
    expect(res.status).toBe(403);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["the wrong audience", { aud: ["someone-else"] }, {}],
    ["the wrong issuer", { iss: "https://evil.cloudflareaccess.com" }, {}],
    ["an expired token", { exp: Math.floor(T0 / 1000) - 120 }, {}],
    ["a token that isn't valid yet", { nbf: Math.floor(T0 / 1000) + 600 }, {}],
    ["a service token", { common_name: "svc.access", email: "owner@example.com" }, {}],
    ["a non-app token", { type: "org" }, {}],
    ["an unknown key ID", {}, { kid: "kid-unknown" }],
    ["another algorithm", {}, { alg: "HS256" }],
    ["a missing email", { email: undefined }, {}],
    ["a non-ASCII email", { email: "ownér@example.com" }, {}],
  ])("refuses %s", async (_, extra, header) => {
    const res = await page("/", await token("owner@example.com", extra, header));
    expect(res.status).toBe(403);
  });

  it("refuses a token signed with another key", async () => {
    const other = await accessKeys("kid-1");
    const res = await page("/", await signJwt(other, claims("owner@example.com", h.clock.now)));
    expect(res.status).toBe(403);
  });

  it("refuses a tampered token", async () => {
    const t = await token("someone@example.com");
    const [hd, , sig] = t.split(".");
    const forged = btoa(JSON.stringify(claims("owner@example.com", h.clock.now))).replace(/={1,2}$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect((await page("/", `${hd}.${forged}.${sig}`)).status).toBe(403);
  });

  it("refuses identity providers that aren't allowed, or unknown", async () => {
    h.identity = { idp: { id: "idp-otp" } };
    expect((await page("/", await token("owner@example.com"))).status).toBe(403);
    h.identity = {};
    expect((await page("/", await token("owner@example.com", { sub: "u2" }))).status).toBe(403);
    h.identity = null;
    expect((await page("/", await token("owner@example.com", { sub: "u3" }))).status).toBe(403);
  });

  it("refuses people who aren't administrators", async () => {
    const res = await page("/", await token("stranger@example.com"));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("<h1>Not an administrator</h1>");
  });

  it("matches emails case-insensitively and records the sign-in", async () => {
    expect((await page("/", await token("Owner@Example.COM"))).status).toBe(200);
    const row = await env.DB.prepare("SELECT last_seen_at, last_idp_id FROM admin_identities WHERE email = 'owner@example.com'").first();
    expect(row).toEqual({ last_seen_at: T0, last_idp_id: IDP });
  });

  it("fetches certificates once and refetches for a new key ID at most once a minute", async () => {
    await page("/", await token("owner@example.com"));
    await page("/", await token("owner@example.com", { sub: "again" }));
    expect(h.certFetches).toBe(1);
    await page("/", await token("owner@example.com", {}, { kid: "kid-new" }));
    expect(h.certFetches).toBe(1);
    h.clock.now += 61_000;
    await page("/", await token("owner@example.com", {}, { kid: "kid-new" }));
    expect(h.certFetches).toBe(2);
  });

  it("fails closed when Access isn't configured", async () => {
    const res = await call(h, "GET", `https://${ADMIN}/`, {
      headers: { "cf-access-jwt-assertion": await token("owner@example.com"), "sec-fetch-site": "none" },
      env: { ACCESS_AUD: "" },
    });
    expect(res.status).toBe(500);
  });

  it("does not let DEV_ADMIN_EMAIL bypass Access on a real host", async () => {
    const res = await call(h, "GET", `https://${ADMIN}/`, { headers: { "sec-fetch-site": "none" }, env: { DEV_ADMIN_EMAIL: "owner@example.com" } });
    expect(res.status).toBe(403);
  });

});

describe("bootstrap", () => {
  it("creates one owner per ADMIN_EMAILS entry, once", async () => {
    const env2 = { ADMIN_EMAILS: "owner@example.com, second@example.com" };
    const res = await call(h, "GET", `https://${ADMIN}/`, {
      headers: { "cf-access-jwt-assertion": await token("second@example.com"), "sec-fetch-site": "none" },
      env: env2,
    });
    expect(res.status).toBe(200);
    const owners = await env.DB.prepare("SELECT a.role, i.email FROM admins a JOIN admin_identities i ON i.admin_id = a.id ORDER BY i.email").all();
    expect(owners.results).toEqual([
      { role: "owner", email: "owner@example.com" },
      { role: "owner", email: "second@example.com" },
    ]);
    const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.bootstrap'").first<{ n: number }>();
    expect(audit?.n).toBe(2);
  });

  it("signs in DEV_ADMIN_EMAIL as the first owner on a .localhost admin host", async () => {
    const res = await call(h, "GET", "http://admin.localhost/", {
      headers: { "sec-fetch-site": "none" },
      env: { ADMIN_HOST: "admin.localhost", DEV_ADMIN_EMAIL: "dev@example.com", ACCESS_AUD: "" },
    });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT admin_id FROM admin_identities WHERE email = 'dev@example.com'").first()).not.toBeNull();
  });

  it("never runs again once an administrator exists", async () => {
    await addOwner("someone@example.com", "adm_someone00000");
    const res = await page("/", await token("owner@example.com"));
    expect(res.status).toBe(403);
  });
});

describe("resource isolation", () => {
  beforeEach(async () => {
    await addOwner();
  });

  it("refuses requests without Sec-Fetch-Site", async () => {
    const res = await call(h, "GET", `https://${ADMIN}/`, { headers: { "cf-access-jwt-assertion": await token("owner@example.com") } });
    expect(res.status).toBe(403);
  });

  it("sends cross-site navigations to the start page", async () => {
    const tok = await token("owner@example.com");
    const deep = await page("/admins", tok, { "sec-fetch-site": "cross-site" });
    expect(deep.status).toBe(302);
    expect(deep.headers.get("location")).toBe("/");
    expect((await page("/", tok, { "sec-fetch-site": "cross-site" })).status).toBe(200);
  });

  it("refuses cross-site subresource requests", async () => {
    const res = await admin(h, "owner@example.com", "GET", JS_PATH, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" } });
    expect(res.status).toBe(403);
  });

  it("accepts changes only from the panel itself, as JSON", async () => {
    const json = { id: "gamma", name: "Gamma", prefix: "g", analytics: false };
    expect((await admin(h, "owner@example.com", "POST", "/api/apps", { json, headers: { "sec-fetch-site": "same-site" } })).status).toBe(403);
    const form = await call(h, "POST", `https://${ADMIN}/api/apps`, {
      headers: { "cf-access-jwt-assertion": await token("owner@example.com"), "sec-fetch-site": "same-origin", "content-type": "text/plain" },
      body: JSON.stringify(json),
    });
    expect(form.status).toBe(415);
    expect((await admin(h, "owner@example.com", "POST", "/api/apps", { json })).status).toBe(200);
  });

  it("sets protective headers", async () => {
    const res = await page("/", await token("owner@example.com"));
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("content-security-policy")).toContain("font-src 'self'");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("managing apps, keys and links", () => {
  beforeEach(async () => {
    await addOwner();
  });

  it("creates an app and a key that works once, with the key shown only at creation", async () => {
    const created = await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "gamma", name: "Gamma", prefix: "g", analytics: true } });
    expect(await body(created)).toEqual({ redirect: "/apps/gamma" });

    const res = await admin(h, "owner@example.com", "POST", "/api/apps/gamma/keys", { json: { label: "prod", allowed_hosts: ["example.com", "*.example.org"] } });
    const { secret, redirect } = await body<{ secret: string; redirect: string }>(res);
    expect(secret).toMatch(/^kisa_[a-z2-7]{12}_[0-9A-Za-z]{43}$/);
    expect(redirect).toBe("/apps/gamma/keys");
    expect((await api(h, secret, "GET", "/v1/me")).status).toBe(200);

    const pageHtml = await (await page("/apps/gamma/keys", await token("owner@example.com"))).text();
    expect(pageHtml).toContain(secret.split("_")[1]!);
    expect(pageHtml).not.toContain(secret.split("_")[2]!);
    const audit = await env.DB.prepare("SELECT group_concat(detail, ' ') AS d FROM audit_log").first<{ d: string }>();
    expect(audit?.d).not.toContain(secret.split("_")[2]!);
    const hash = await env.DB.prepare("SELECT key_hash FROM api_keys").first<{ key_hash: string }>();
    expect(audit?.d).not.toContain(hash!.key_hash);
    expect(pageHtml).not.toContain(hash!.key_hash);
  });

  it("shows the API base URL on the Keys tab, before the app has a key", async () => {
    await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "gamma", name: "Gamma", prefix: "g" } });
    const html = await (await page("/apps/gamma/keys", await token("owner@example.com"))).text();
    expect(html).toContain("No active keys");
    for (const address of [`https://${API}`, `https://${API}/v1`]) {
      expect(html).toContain(`<code class="lit">${address}</code>`);
      expect(html).toContain(`data-copy="${address}"`);
    }
  });

  it("refuses prefixes that are taken, reserved or invalid", async () => {
    await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "gamma", name: "Gamma", prefix: "g" } });
    for (const json of [
      { id: "delta", name: "D", prefix: "g" },
      { id: "delta", name: "D", prefix: "api" },
      { id: "delta", name: "D", prefix: "toolong" },
      { id: "gamma", name: "D", prefix: "d" },
    ]) {
      const res = await admin(h, "owner@example.com", "POST", "/api/apps", { json });
      expect(res.status, JSON.stringify(json)).toBeGreaterThanOrEqual(400);
    }
  });

  it("refuses allowlist entries that cover a public suffix", async () => {
    await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "gamma", name: "Gamma", prefix: "g" } });
    const res = await admin(h, "owner@example.com", "POST", "/api/apps/gamma/keys", { json: { allowed_hosts: ["*.github.io"] } });
    expect(res.status).toBe(400);
  });

  it("rotates a key, which revokes the old one at once", async () => {
    const s = await seed(h);
    const rotated = await body<{ secret: string }>(await admin(h, "owner@example.com", "POST", `/api/keys/${s.keyAId}/rotate`, { json: {} }));
    expect((await api(h, rotated.secret, "GET", "/v1/me")).status).toBe(200);
    expect((await api(h, s.keyA, "GET", "/v1/me")).status).toBe(401);

    const id = rotated.secret.split("_")[1]!;
    const keys = await env.DB.prepare("SELECT id, label, allowed_hosts, revoked_at IS NULL AS live FROM api_keys WHERE app_id = 'alpha' ORDER BY live").all<{ id: string; label: string; allowed_hosts: string; live: number }>();
    expect(keys.results.map((k) => [k.id, k.live])).toEqual([[s.keyAId, 0], [id, 1]]);
    expect(keys.results[1]!.label).toBe(keys.results[0]!.label);
    expect(keys.results[1]!.allowed_hosts).toBe(keys.results[0]!.allowed_hosts);
    const audit = await env.DB.prepare("SELECT action, target FROM audit_log WHERE target IN (?, ?) AND actor LIKE 'admin:%' ORDER BY id DESC LIMIT 3").bind(s.keyAId, id).all<{ action: string; target: string }>();
    expect(audit.results.toReversed()).toEqual([
      { action: "key.create", target: id },
      { action: "key.rotate", target: id },
      { action: "key.revoke", target: s.keyAId },
    ]);
  });

  it("rotates a key only once, even when asked twice at the same moment", async () => {
    const s = await seed(h);
    const rotate = () => admin(h, "owner@example.com", "POST", `/api/keys/${s.keyAId}/rotate`, { json: {} });
    const statuses = (await Promise.all([rotate(), rotate()])).map((r) => r.status);
    expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 409]);
    expect((await rotate()).status).toBe(409);
    const live = await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE app_id = 'alpha' AND revoked_at IS NULL").first<{ n: number }>();
    expect(live?.n).toBe(1);
  });

  it("warns before rotating that the old key stops working", async () => {
    const s = await seed(h);
    const html = await (await page("/apps/alpha/keys", await token("owner@example.com"))).text();
    const form = html.split("<form").find((f) => f.includes(`/api/keys/${s.keyAId}/rotate`));
    expect(form).toContain('data-confirm-title="Rotate this key?"');
    expect(form).toContain("is revoked immediately");
  });

  it("suspends an app, which stops its keys but not its links", async () => {
    const s = await seed(h);
    const l = await body<{ short_url: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x" }));
    await admin(h, "owner@example.com", "PATCH", "/api/apps/alpha", { json: { suspended: true } });
    expect((await api(h, s.keyA, "GET", "/v1/me")).status).toBe(403);
    expect((await call(h, "GET", l.short_url)).status).toBe(302);
  });

  it("creates root slugs, which keys can't", async () => {
    await seed(h);
    const res = await admin(h, "owner@example.com", "POST", "/api/apps/alpha/links", { json: { url: "http://intranet.example:8080/", slug: "Home", root: true } });
    expect(res.status).toBe(200);
    expect((await call(h, "GET", `https://${SHORT}/home`)).headers.get("location")).toBe("http://intranet.example:8080/");
    const prefix = await admin(h, "owner@example.com", "POST", "/api/apps/alpha/links", { json: { url: "https://example.com/", slug: "a", root: true } });
    expect(prefix.status).toBe(409);
  });

  it("shows a sealed link's short URL once and never renders it", async () => {
    await seed(h);
    const slug = "q8w3e5r7t9y2u4i6o8p3a5s7d9";
    const res = await admin(h, "owner@example.com", "POST", "/api/apps/alpha/links", { json: { url: "https://example.com/share/tok-123", slug, sealed: true } });
    const out = await body<{ secret: string; redirect: string }>(res);
    expect(out.secret).toBe(`https://${SHORT}/a/${slug}`);
    const tok = await token("owner@example.com");
    for (const path of [out.redirect, "/apps/alpha", "/audit"]) {
      const html = await (await page(path, tok)).text();
      expect(html, path).not.toContain(slug);
      expect(html, path).not.toContain("tok-123");
    }
  });

  it("names who made a link and who acted in the audit log: administrators by name, keys by label", async () => {
    const s = await seed(h);
    await env.DB.prepare("UPDATE admins SET name = 'Sam' WHERE id = ?").bind(s.owner.admin.id).run();
    const made = await body<{ id: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/named" }));
    await admin(h, "owner@example.com", "PATCH", `/api/links/${made.id}`, { json: { note: "Named" } });
    const tok = await token("owner@example.com");
    const link = await (await page(`/links/${made.id}`, tok)).text();
    expect(link).toContain("by the key “alpha key”");
    expect(link).toContain("by Sam");
    expect(link).not.toContain(`key:${s.keyAId}<`);
    const audit = await (await page("/audit", tok)).text();
    expect(audit).toContain("the key “alpha key”");
    expect(audit).toContain(">Sam<");
  });

  it("escapes what administrators and apps type", async () => {
    await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "xss", name: "<script>alert(1)</script>", prefix: "x" } });
    const html = await (await page("/", await token("owner@example.com"))).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("restores a deleted link from the audit log", async () => {
    const s = await seed(h);
    const l = await body<{ id: string; short_url: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/doc", slug: "doc" }));
    await admin(h, "owner@example.com", "DELETE", `/api/links/${l.id}`);
    expect((await call(h, "GET", l.short_url)).status).toBe(404);
    const row = await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'link.delete'").first<{ id: number }>();
    const res = await admin(h, "owner@example.com", "POST", `/api/audit/${row!.id}/restore`, { json: {} });
    expect(res.status).toBe(200);
    expect((await call(h, "GET", l.short_url)).headers.get("location")).toBe("https://example.com/doc");
  });
});

describe("administrators", () => {
  beforeEach(async () => {
    await addOwner();
  });

  it("are managed by owners only", async () => {
    await admin(h, "owner@example.com", "POST", "/api/admins", { json: { name: "Helper", role: "admin", emails: ["helper@example.com", "Helper@Work.example"] } });
    const tok = await token("helper@work.example");
    expect((await page("/", tok)).status).toBe(200);
    expect((await page("/admins", tok)).status).toBe(403);
    const res = await admin(h, "helper@example.com", "POST", "/api/admins", { json: { name: "Sneaky", role: "owner", emails: ["sneaky@example.com"] } });
    expect(res.status).toBe(403);
  });

  it("can have several identities, and lose access when disabled", async () => {
    await admin(h, "owner@example.com", "POST", "/api/admins", { json: { name: "Helper", role: "admin", emails: ["helper@example.com"] } });
    const helper = await env.DB.prepare("SELECT admin_id FROM admin_identities WHERE email = 'helper@example.com'").first<{ admin_id: string }>();
    await admin(h, "owner@example.com", "POST", `/api/admins/${helper!.admin_id}/identities`, { json: { email: "helper@other.example" } });
    expect((await page("/", await token("helper@other.example"))).status).toBe(200);

    await admin(h, "owner@example.com", "PATCH", `/api/admins/${helper!.admin_id}`, { json: { disabled: true } });
    expect((await page("/", await token("helper@other.example", { sub: "x" }))).status).toBe(403);
  });

  it("can't remove themselves or the identity they're using", async () => {
    expect((await admin(h, "owner@example.com", "PATCH", "/api/admins/adm_owner0000000", { json: { disabled: true } })).status).toBe(403);
    expect((await admin(h, "owner@example.com", "PATCH", "/api/admins/adm_owner0000000", { json: { role: "admin" } })).status).toBe(403);
    expect((await admin(h, "owner@example.com", "DELETE", `/api/identities/${encodeURIComponent("owner@example.com")}`)).status).toBe(403);
    const row = await env.DB.prepare("SELECT role, disabled_at FROM admins WHERE id = 'adm_owner0000000'").first();
    expect(row).toEqual({ role: "owner", disabled_at: null });
  });

  it("refuse to give one email to two administrators", async () => {
    const res = await admin(h, "owner@example.com", "POST", "/api/admins", { json: { name: "Copy", role: "admin", emails: ["owner@example.com"] } });
    expect(res.status).toBe(409);
  });

  it("stop working mid-session when disabled", async () => {
    await addOwner("other@example.com", "adm_other0000000");
    await admin(h, "owner@example.com", "PATCH", "/api/admins/adm_other0000000", { json: { disabled: true } });
    const res = await admin(h, "other@example.com", "POST", "/api/apps", { json: { id: "late", name: "Late", prefix: "l" } });
    expect(res.status).toBe(403);
    expect(await env.DB.prepare("SELECT id FROM apps WHERE id = 'late'").first()).toBeNull();
  });
});

describe("audit log", () => {
  it("records who did what, with the identity used", async () => {
    await addOwner();
    await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "gamma", name: "Gamma", prefix: "g" } });
    const row = await env.DB.prepare("SELECT actor, identity, action, target FROM audit_log WHERE action = 'app.create'").first();
    expect(row).toEqual({ actor: "admin:adm_owner0000000", identity: "owner@example.com", action: "app.create", target: "gamma" });
  });
});


describe("the administrators page and the layout", () => {
  it("lists the apps and active keys each person created, with revoke buttons", async () => {
    const s = await seed(h);
    const html = await (await page("/admins", await token("owner@example.com"))).text();
    expect(html).toContain(s.keyAId);
    expect(html).toContain(`/api/keys/${s.keyAId}/revoke`);
    expect(html).toContain('href="/apps/alpha"');
  });

  it("suggests removing ADMIN_EMAILS once an owner exists", async () => {
    await addOwner();
    const html = await (await page("/", await token("owner@example.com"))).text();
    expect(html).toContain("ADMIN_EMAILS is still set");
    const without = await call(h, "GET", `https://${ADMIN}/`, {
      headers: { "cf-access-jwt-assertion": await token("owner@example.com", { sub: "n" }), "sec-fetch-site": "none" },
      env: { ADMIN_EMAILS: "" },
    });
    expect(await without.text()).not.toContain("ADMIN_EMAILS is still set");
  });

  it("serves its stylesheet, script, arc field and fonts under names that change with them, kept for a year", async () => {
    await addOwner();
    const tok = await token("owner@example.com");
    const html = await (await page("/", tok)).text();
    expect(html).toContain(`href="${CSS_PATH}"`);
    expect(html).toContain(`src="${JS_PATH}"`);
    const assets: [string, string][] = [
      [CSS_PATH, "text/css; charset=utf-8"],
      [JS_PATH, "text/javascript; charset=utf-8"],
      [`/assets/${FIELD.file}`, "image/svg+xml"],
      [`/assets/${FONTS[0]!.file}`, "font/woff2"],
    ];
    for (const [path, type] of assets) {
      const res = await page(path, tok, { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "style" });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toBe(type);
      expect(res.headers.get("cache-control"), path).toBe("private, max-age=31536000, immutable");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(res.headers.get("cross-origin-resource-policy"), path).toBe("same-origin");
    }
    const font = await page(`/assets/${FONTS[0]!.file}`, tok);
    expect(new Uint8Array(await font.arrayBuffer()).subarray(0, 4)).toEqual(new Uint8Array([0x77, 0x4f, 0x46, 0x32])); // wOF2
    const css = await (await page(CSS_PATH, tok)).text();
    for (const f of [...FONTS, FIELD]) expect(css).toContain(`/assets/${f.file}`);
    const missing = await page("/assets/app.00000000.css", tok);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });

  it("draws the visits on a map: each country shaded by its count, small ones as dots, the rest named", async () => {
    await seed(h);
    const tok = await token("owner@example.com");
    const world = [
      { value: "GB", visits: 120 },
      { value: "TR", visits: 9 },
      { value: "SG", visits: 4 },
      { value: "XX", visits: 3 },
      { value: "DE", visits: 1 },
    ];
    const queries: string[] = [];
    const sql = {
      async query(q: { query: string }) {
        queries.push(q.query);
        if (q.query.includes("blob2 AS value") && q.query.includes("LIMIT 300")) return { data: world, meta: [], rows: world.length };
        if (q.query.includes("GROUP BY")) return { data: [], meta: [], rows: 0 };
        return { data: [{ visits: 137 }], meta: [], rows: 1 };
      },
    } as unknown as AnalyticsSQLBinding;
    const res = await call(h, "GET", `https://${ADMIN}/apps/alpha/stats`, {
      headers: { "cf-access-jwt-assertion": tok, "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      env: { VISITS_SQL: sql },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/class="land c5" d="[^"]+"><title>United Kingdom: 120 visits<\/title>/);
    expect(html).toMatch(/class="land c3" d="[^"]+"><title>Türkiye: 9 visits<\/title>/);
    expect(html).toMatch(/class="land c1" d="[^"]+"><title>Germany: 1 visit<\/title>/);
    expect(html).toMatch(/class="land c0" d="[^"]+"><title>France: no visits<\/title>/);
    // Singapore is too small for the map: a dot, as it has visits; Malta, with none, isn't drawn.
    expect(html).toMatch(/<circle class="dot c2" cx="\d+" cy="\d+" r="4"><title>Singapore: 4 visits<\/title>/);
    expect(html).not.toContain("<title>Malta");
    expect(html).toContain("Not on the map: Unknown (3).");
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) expect(q).toContain("blob4 <> 'bot'");
  });

  it("puts counts in the map's five steps on a log scale, so that one visit still shows", () => {
    expect(mapSteps(120)).toEqual([1, 5, 16, 45, 120]);
    expect([0, 1, 2, 5, 6, 120, 500].map((n) => stepOf(n, mapSteps(120)))).toEqual([0, 1, 2, 2, 3, 5, 5]);
    // With one visit in all, every step but the last is empty, and that one visit is the darkest.
    expect(mapSteps(1)).toEqual([0, 0, 0, 0, 1]);
    expect(stepOf(1, mapSteps(1))).toBe(5);
  });

  it("shows each of an app's pages as a tab of it", async () => {
    await seed(h);
    const tok = await token("owner@example.com");
    for (const [path, label] of [["/apps/alpha", "Links"], ["/apps/alpha/keys", "Keys"], ["/apps/alpha/stats", "Visits"], ["/apps/alpha/settings", "Settings"]] as const) {
      const res = await page(path, tok);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html, path).toContain(`<a href="${path}" aria-current="page">`);
      expect(html, path).toMatch(new RegExp(`aria-current="page"><svg[^]*?</svg><span>${label}</span>`));
    }
    expect((await page("/apps/nope/keys", tok)).status).toBe(404);
  });

  it("show the version of Kısa to people who are signed in, and only to them", async () => {
    await addOwner();
    expect(await (await page("/", await token("owner@example.com"))).text()).toContain(`Kısa ${VERSION}`);
    const refused = await page("/", await token("stranger@example.com"));
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain(VERSION);
  });
});

describe("identity routes", () => {
  it("decode the email once and refuse malformed ones cleanly", async () => {
    await addOwner();
    await admin(h, "owner@example.com", "POST", "/api/admins", { json: { name: "Pct", role: "admin", emails: ["a%41b@example.com"] } });
    const res = await admin(h, "owner@example.com", "DELETE", `/api/identities/${encodeURIComponent("a%41b@example.com")}`);
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT email FROM admin_identities WHERE email = 'a%41b@example.com'").first()).toBeNull();
    const bad = await admin(h, "owner@example.com", "DELETE", "/api/identities/%E0%A4%A");
    expect(bad.status).toBeLessThan(500);
  });
});

describe("the format rules of form fields", () => {
  it("are ones browsers accept: they compile a pattern with the v flag, and ignore one that fails", async () => {
    const h = await harness();
    await resetDb();
    await seed(h);
    const pages = await Promise.all(["/", "/apps/alpha"].map(async (path) => (await admin(h, "owner@example.com", "GET", path)).text()));
    const patterns = pages.flatMap((page) => Array.from(page.matchAll(/ pattern="([^"]+)"/g), (m) => m[1] ?? ""));
    const rule = (start: string) => new RegExp(`^(?:${patterns.find((p) => p.startsWith(start)) ?? "missing"})$`, "v");
    for (const p of patterns) expect(() => new RegExp(p, "v"), p).not.toThrow();
    expect(rule("[A-Za-z0-9").test("my-Slug-1")).toBe(true);
    expect(rule("[A-Za-z0-9").test("my_slug")).toBe(false);
    expect(rule("[a-z0-9][").test("my-app")).toBe(true);
    expect(rule("[a-z0-9][").test("-app")).toBe(false);
  });
});

describe("the tab's icon", () => {
  it("is named by every page and served by the panel itself, as its content policy asks", async () => {
    const h = await harness();
    await resetDb();
    await seed(h);
    const page = await (await admin(h, "owner@example.com", "GET", "/")).text();
    const href = /<link rel="icon" type="image\/svg\+xml" href="(\/assets\/icon\.[0-9a-f]{8}\.svg)"/.exec(page)?.[1] ?? "";
    const res = await admin(h, "owner@example.com", "GET", href);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  });
});
