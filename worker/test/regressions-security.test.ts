// Regression tests from the security review and pen test of December 2026. Each one failed
// against the code it was written for, and asserts the behaviour the fix promises.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { removeIdentity, type Session } from "../src/core/admin";
import { deleteLink } from "../src/core/links";
import type { LinkRow } from "../src/core/types";
import { readConfig, type Bindings } from "../src/env";
import { referrerDomain } from "../src/lib/ua";
import { addOwner, admin, ADMIN, API, AUD, body, bulkLinks, call, claims, harness, IDP, meteredD1, resetDb, seed, SHORT, signJwt, T0, type Harness, type Seed } from "./helpers";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

describe("the panel draws what a key stores at a bounded cost", () => {
  it("draws a URL of a thousand slashes in at most 16 pieces", async () => {
    const url = `https://example.com/${"/".repeat(1000)}end`;
    const created = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { url } });
    expect(created.status).toBe(201);
    const page = await (await admin(h, "owner@example.com", "GET", "/apps/alpha")).text();
    expect(page.match(/<wbr\/?>/g)?.length ?? 0).toBeLessThanOrEqual(16);
    expect(page).toContain("/".repeat(100));
  });
});

describe("forms that the script sends", () => {
  it("are posts, so that a submit without the script puts nothing in the URL", async () => {
    const page = await (await admin(h, "owner@example.com", "GET", "/apps/alpha")).text();
    const forms = page.match(/<form [^>]*data-api=[^>]*>/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const f of forms) expect(f).toContain('method="post"');
  });
});

describe("names and labels lose control and direction characters", () => {
  it("stores an app's name without them, and the confirmation that names it can't be reversed", async () => {
    const res = await admin(h, "owner@example.com", "POST", "/api/apps", { json: { id: "spoof", name: "Pay\u202ests\u0007nem", prefix: "sp" } });
    expect(res.status).toBeLessThan(300);
    const row = await env.DB.prepare("SELECT name FROM apps WHERE id = 'spoof'").first<{ name: string }>();
    expect(row?.name).toBe("Paystsnem");
  });

  it("stores a key's label without them", async () => {
    const res = await admin(h, "owner@example.com", "PATCH", `/api/keys/${s.keyAId}`, { json: { label: "lbl\u202eevil\u2066" } });
    expect(res.status).toBeLessThan(300);
    const row = await env.DB.prepare("SELECT label FROM api_keys WHERE id = ?").bind(s.keyAId).first<{ label: string }>();
    expect(row?.label).toBe("lblevil");
  });

  it("keeps them out of a confirmation even for a label stored before", async () => {
    await env.DB.prepare("UPDATE api_keys SET label = ? WHERE id = ?").bind("old\u202elabel", s.keyAId).run();
    const page = await (await admin(h, "owner@example.com", "GET", "/apps/alpha/keys")).text();
    const confirms = page.match(/data-confirm="[^"]*"/g) ?? [];
    expect(confirms.some((c) => c.includes("oldlabel"))).toBe(true);
    for (const c of confirms) expect(c).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
  });
});

describe("HTTPS is remembered by browsers on each host", () => {
  it("sends Strict-Transport-Security from the panel, the API and the short host", async () => {
    const panel = await admin(h, "owner@example.com", "GET", "/");
    const apiRes = await call(h, "GET", `https://${API}/v1/me`, { headers: { authorization: `Bearer ${s.keyA}` } });
    const short = await call(h, "GET", `https://${SHORT}/nothing-here`);
    for (const res of [panel, apiRes, short]) expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });
});

describe("visit counts keep only public referrer names", () => {
  it("counts a private host name as other", () => {
    for (const r of ["https://jsmith-laptop.local:8080/notes", "https://payroll.corp/emp/1", "https://nas.home.arpa/", "https://intranet/x"]) {
      expect(referrerDomain(r)).toBe("other");
    }
    expect(referrerDomain("https://www.google.com/search?q=x")).toBe("google.com");
    expect(referrerDomain("https://a.b.example.co.uk/")).toBe("example.co.uk");
  });
});

describe("HOME_URL, NOT_FOUND_URL and the host settings", () => {
  const base = (over: Partial<Bindings>): Bindings => ({ ...h.env, ...over });

  it("ignores a redirect setting that would loop or isn't a URL, and says so", () => {
    const cfg = readConfig(base({ HOME_URL: "example.com", NOT_FOUND_URL: `https://${SHORT}/missing` }));
    expect(cfg.homeUrl).toBeNull();
    expect(cfg.notFoundUrl).toBeNull();
    expect(cfg.ignoredSettings).toEqual(["HOME_URL", "NOT_FOUND_URL"]);
    const ok = readConfig(base({ HOME_URL: " https://example.com/welcome ", NOT_FOUND_URL: "" }));
    expect(ok.homeUrl).toBe("https://example.com/welcome");
    expect(ok.ignoredSettings).toEqual([]);
  });

  it("answers 404 at the root instead of looping when HOME_URL can't be used", async () => {
    const res = await call(h, "GET", `https://${SHORT}/`, { env: { HOME_URL: "example.com" } });
    expect(res.status).toBe(404);
  });

  it("tells the owners which setting is ignored", async () => {
    h.env.NOT_FOUND_URL = "not a url";
    const page = await (await admin(h, "owner@example.com", "GET", "/")).text();
    expect(page).toContain("NOT_FOUND_URL is ignored");
  });

  it("writes a Unicode host in punycode, as the Host header carries it", () => {
    const cfg = readConfig(base({ SHORT_HOST: "Kısa.Example." }));
    expect(cfg.shortHost).toBe(new URL("https://kısa.example").hostname);
    expect(cfg.shortHost.startsWith("xn--")).toBe(true);
  });
});

describe("ctx.access on every request", () => {
  it("refuses a token the isolate has seen before when ctx.access is missing", async () => {
    const token = await signJwt(h.keys, claims("owner@example.com", h.clock.now));
    expect((await admin(h, "owner@example.com", "GET", "/", { token })).status).toBe(200);
    h.identity = null;
    expect((await admin(h, "owner@example.com", "GET", "/", { token })).status).toBe(403);
  });

  it("refuses ctx.access for another Access application", async () => {
    const token = await signJwt(h.keys, claims("owner@example.com", h.clock.now));
    const ctx = createExecutionContext();
    Object.assign(ctx, { access: { aud: `${AUD}-other`, getIdentity: async () => ({ idp: { id: IDP } }) } });
    const req = new Request(`https://${ADMIN}/`, { headers: { "cf-access-jwt-assertion": token, "sec-fetch-site": "same-origin" } });
    const res = await h.handler.fetch!(req as Request<unknown, IncomingRequestCfProperties>, h.env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(403);
  });

  it("refuses when ctx.access names another person than the token", async () => {
    h.identity = { idp: { id: IDP }, email: "attacker@evil.example" };
    expect((await admin(h, "owner@example.com", "GET", "/admins")).status).toBe(403);
    h.identity = { idp: { id: IDP }, email: "Owner@Example.com" };
    expect((await admin(h, "owner@example.com", "GET", "/admins")).status).toBe(200);
  });
});

describe("an owner who lost the email they signed in with", () => {
  it("can't finish removing another owner's email, so two owners can't lock each other out", async () => {
    // Owner A signs in with a@ and also holds old@, which no longer works; owner B signs in with b@.
    const a = await addOwner("a@example.com", "adm_ownera000000");
    await env.DB.prepare("INSERT INTO admin_identities (email, admin_id, added_at) VALUES ('old@example.com', 'adm_ownera000000', ?)").bind(T0).run();
    const b: Session = await addOwner("b@example.com", "adm_ownerb000000");
    // A removes b@ first; B's request, already signed in, then tries to remove a@.
    await removeIdentity(h.db(), a, "b@example.com", T0);
    await expect(removeIdentity(h.db(), b, "a@example.com", T0)).rejects.toMatchObject({ code: "unauthorized" });
    const left = await env.DB.prepare("SELECT email FROM admin_identities WHERE admin_id = 'adm_ownera000000' ORDER BY email").all<{ email: string }>();
    expect(left.results.map((r) => r.email)).toEqual(["a@example.com", "old@example.com"]);
  });

  it("can't change links either", async () => {
    const created = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { url: "https://example.com/x" } });
    const { id } = await body<{ id: string }>(created);
    const row = await env.DB.prepare("SELECT * FROM links WHERE id = ?").bind(id).first<LinkRow>();
    // The owner's request signed in with owner@; another owner moved that email away meanwhile.
    await env.DB.prepare("UPDATE admin_identities SET email = 'second@example.com' WHERE email = ?").bind(s.owner.email).run();
    const outcome = await deleteLink(h.db(), s.owner.actor, row!, T0);
    expect(outcome).toEqual({ kind: "error", code: "unauthorized" });
    expect(await env.DB.prepare("SELECT 1 AS one FROM links WHERE id = ?").bind(id).first()).not.toBeNull();
  });
});

describe("rewrite-origin reads in proportion to what it moves", () => {
  it("reads a few rows to move one link with a high ID in a large app", async () => {
    await bulkLinks(1500);
    await env.DB.prepare(
      `INSERT INTO paths (path, kind, app_id) VALUES ('a/high', 'chosen', 'alpha');`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO links (id, path, app_id, kind, sealed, url, origin, expires_at, note, version, created_by, updated_by, created_at, updated_at)
       VALUES ('lnk_zzzzzzzzzzzz', 'a/high', 'alpha', 'chosen', 0, 'https://x.example.org/p', 'https://x.example.org', NULL, NULL, 1, 'key:x', 'key:x', ?, ?)`,
    ).bind(T0, T0).run();
    const meter = { rowsRead: 0 };
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: "https://x.example.org", to: "https://y.example.org" },
      env: { DB: meteredD1(env.DB, meter) },
    });
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ updated: 1, skipped: [], next: null });
    expect(meter.rowsRead).toBeLessThan(200);
  });
});
