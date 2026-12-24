// Regression tests from the adversarial reviews of the code. Each failed
// against the code it was written for, and asserts the behaviour the design
// (README.md, docs/decisions.md, openapi/kisa-v1.yaml) promises.
//
// Round 4: what a request answers when it lost a race or its actor was
// revoked meanwhile, and the checks and pages that said less than they should.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/core/admin";
import { Db } from "../src/core/db";
import { createLink, restoreLink } from "../src/core/links";
import type { LinkKind } from "../src/core/types";
import { parseAllowEntry } from "../src/lib/urls";
import { addOwner, ADMIN, api, API, body, call, claims, harness, hookedD1, resetDb, seed, SHORT, signJwt, T0, type Harness, type Seed } from "./helpers";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

/** A panel request as `email`, optionally with other bindings (such as a hooked D1). */
async function panel(method: string, path: string, opts: { json?: unknown; env?: Record<string, unknown>; email?: string } = {}): Promise<Response> {
  return call(h, method, `https://${ADMIN}${path}`, {
    headers: {
      "cf-access-jwt-assertion": await signJwt(h.keys, claims(opts.email ?? "owner@example.com", h.clock.now)),
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    },
    json: opts.json,
    env: opts.env ?? {},
  });
}

async function auditRows(action: string): Promise<{ actor: string; target: string | null; detail: string | null }[]> {
  return (await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = ? ORDER BY id").bind(action).all<{ actor: string; target: string | null; detail: string | null }>()).results;
}

async function run(sql: string, ...params: unknown[]): Promise<void> {
  await env.DB.prepare(sql).bind(...params).run();
}
const revokeKeyA = () => run("UPDATE api_keys SET revoked_at = ? WHERE id = ?", T0, s.keyAId);
const disableOwner = () => run("UPDATE admins SET disabled_at = ? WHERE id = 'adm_owner0000000'", T0);

/** Creates a link with key A and deletes it, leaving its link.delete audit row. */
async function deletedLink(url: string): Promise<{ id: string; auditId: number }> {
  const link = await body<{ id: string }>(await api(h, s.keyA, "POST", "/v1/links", { url }));
  expect((await api(h, s.keyA, "DELETE", `/v1/links/${link.id}`)).status).toBe(204);
  const row = await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'link.delete' AND target = ?").bind(link.id).first<{ id: number }>();
  return { id: link.id, auditId: row!.id };
}

describe("a PATCH whose key is revoked and whose link is deleted meanwhile", () => {
  it("answers 401: the guard is checked before the link's absence", async () => {
    const link = await body<{ id: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/p" }));
    const db = hookedD1(env.DB, async () => {
      await revokeKeyA();
      await run("DELETE FROM links WHERE id = ?", link.id);
    });
    const res = await call(h, "PATCH", `https://${API}/v1/links/${link.id}`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { note: "x" }, env: { DB: db } });
    expect(res.status).toBe(401);
  });
});

describe("a create through POST /v1/links whose key is revoked meanwhile", () => {
  it("answers 401 with WWW-Authenticate, as every other 401", async () => {
    const db = hookedD1(env.DB, revokeKeyA);
    const res = await call(h, "POST", `https://${API}/v1/links`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { url: "https://example.com/c" }, env: { DB: db } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });
});

describe("a batch whose key is revoked after it starts", () => {
  it("answers every item 401, not 503 for the ones D1 had no queries left for", async () => {
    const db = hookedD1(env.DB, revokeKeyA);
    const links = Array.from({ length: 20 }, (_, i) => ({ url: `https://example.com/b/${i}`, slug: `item-${i}` }));
    const res = await call(h, "POST", `https://${API}/v1/links/batch`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { links }, env: { DB: db } });
    const out = await body<{ results: { status: number }[] }>(res);
    expect(out.results.map((r) => r.status)).toEqual(Array.from({ length: 20 }, () => 401));
  });
});

describe("adding an identity, by an owner disabled meanwhile", () => {
  it("answers 401, not that the email belongs to someone else", async () => {
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    const res = await panel("POST", "/api/admins/adm_helper000000/identities", { json: { email: "fresh@example.com" }, env: { DB: hookedD1(env.DB, disableOwner) } });
    expect(res.status).toBe(401);
    expect(await auditRows("identity.add")).toHaveLength(0);
  });
});

describe("moving an identity", () => {
  it("logs both administrators' names, as the design says", async () => {
    await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    await run("UPDATE admins SET name = 'Helper' WHERE id = 'adm_helper000000'");
    await run("UPDATE admins SET name = 'Second' WHERE id = 'adm_second000000'");
    expect((await panel("POST", `/api/identities/${encodeURIComponent("helper@example.com")}/move`, { json: { admin_id: "adm_second000000" } })).status).toBe(200);
    const [row] = await auditRows("identity.move");
    expect(JSON.parse(row!.detail!)).toMatchObject({ from: "adm_helper000000", from_name: "Helper", to: "adm_second000000", to_name: "Second" });
  });
});

describe("restoring a deleted link", () => {
  it("by an administrator disabled meanwhile answers 401, not that the slug is taken", async () => {
    const { auditId } = await deletedLink("https://example.com/r1");
    const res = await panel("POST", `/api/audit/${auditId}/restore`, { json: {}, env: { DB: hookedD1(env.DB, disableOwner) } });
    expect(res.status).toBe(401);
  });

  it("twice in the same millisecond restores it once and credits only the first", async () => {
    const { auditId } = await deletedLink("https://example.com/r2");
    const row = await env.DB.prepare("SELECT detail FROM audit_log WHERE id = ?").bind(auditId).first<{ detail: string }>();
    const d = JSON.parse(row!.detail) as { id: string; app_id: string; kind: LinkKind; path: string; url: string; origin: string; expires_at: number | null; note: string | null };
    const actor = { type: "admin" as const, adminId: "adm_owner0000000", email: "owner@example.com" };
    const input = { id: d.id, app_id: d.app_id, kind: d.kind, path: d.path, url: d.url, origin: d.origin, ios_url: null, ios_origin: null, android_url: null, android_origin: null, expires_at: d.expires_at, note: d.note ?? null };
    expect((await restoreLink(new Db(env.DB), actor, input, T0)).kind).toBe("created");
    expect((await restoreLink(new Db(env.DB), actor, input, T0)).kind).toBe("conflict");
    expect(await auditRows("link.restore")).toHaveLength(1);
  });

  it("refuses a destination that has become one of Kısa's own hosts, which would loop", async () => {
    const { id, auditId } = await deletedLink("https://example.com/r3");
    const res = await panel("POST", `/api/audit/${auditId}/restore`, { json: {}, env: { SHORT_HOST_ALIASES: "example.com" } });
    expect(res.status).toBe(400);
    expect(await env.DB.prepare("SELECT id FROM links WHERE id = ?").bind(id).first()).toBeNull();
  });
});

describe("creating an app twice in the same millisecond", () => {
  it("makes it once, logs it once, and tells the second request the ID is taken", async () => {
    const input = { id: "gamma", name: "Gamma", prefix: "g", analytics: false };
    // The second request passes its own check for a free ID; the first commits before its batch.
    const db = new Db(
      hookedD1(env.DB, async () => {
        await createApp(new Db(env.DB), s.owner, input, T0);
      }),
    );
    await expect(createApp(db, s.owner, { ...input, name: "Other", analytics: true }, T0)).rejects.toMatchObject({ code: "slug_taken" });
    const rows = (await auditRows("app.create")).filter((r) => r.target === "gamma");
    expect(rows.map((r) => (JSON.parse(r.detail!) as { name: string }).name)).toEqual(["Gamma"]);
  });
});

describe("a generated link whose every slug collides", () => {
  it("makes no more D1 queries than the request has left", async () => {
    // Each batch "misses", as if the slug were taken, so every attempt also looks for why.
    const missing = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async (stmts: D1PreparedStatement[]) => stmts.map(() => ({ results: [], success: true, meta: {} })),
    } as unknown as D1Database;
    const db = new Db(missing, 6);
    const dest = { href: "https://example.com/budget", origin: "https://example.com", host: "example.com" };
    const actor = { type: "key" as const, keyId: s.keyAId, appId: "alpha" };
    const out = await createLink(db, actor, "alpha", { dest, ios: null, android: null, kind: "generated", path: null, expiresAt: null, note: null, sealed: false }, T0);
    expect(out).toMatchObject({ kind: "error", code: "unavailable" });
    expect(db.used).toBeLessThanOrEqual(6);
  });
});

describe("the audit log filtered by actor", () => {
  it("is read through an index in ID order, never by sorting all of that actor's rows", async () => {
    const plan = await env.DB.prepare("EXPLAIN QUERY PLAN SELECT * FROM audit_log WHERE id < ? AND actor = ? ORDER BY id DESC LIMIT 100")
      .bind(Number.MAX_SAFE_INTEGER, "key:x")
      .all<{ detail: string }>();
    const text = plan.results.map((r) => r.detail).join("\n");
    expect(text).toContain("audit_log_actor_id");
    expect(text).not.toContain("TEMP B-TREE");
  });
});

describe("allowlist entries with user information, a query, a fragment or a backslash", () => {
  it("are refused, not read as some other host", () => {
    for (const entry of ["https://example.com@evil.example", "evil.example\\@example.com", "example.com?x:8443", "example.com#top", "ex%61mple.com"]) {
      expect(parseAllowEntry(entry, new Set()), entry).toBeNull();
    }
    expect(parseAllowEntry("*.example.org", new Set())).not.toBeNull();
  });
});

describe("saving a key unchanged", () => {
  it("logs nothing, as for apps and links", async () => {
    expect((await panel("PATCH", `/api/keys/${s.keyAId}`, { json: {} })).status).toBe(200);
    expect(await auditRows("key.update")).toHaveLength(0);
  });
});

describe("stats lists with a real 'other' among the top values", () => {
  it("still name ten values", async () => {
    const rows = [{ value: "other", visits: 50 }, ...Array.from({ length: 10 }, (_, i) => ({ value: `site${i}.example.com`, visits: 20 - i }))];
    const total = rows.reduce((n, r) => n + r.visits, 0);
    const sql = {
      async query(q: { query: string }) {
        if (q.query.includes("blob3 AS value")) return { data: rows, meta: [], rows: rows.length };
        if (q.query.includes("GROUP BY")) return { data: [], meta: [], rows: 0 };
        return { data: [{ visits: total }], meta: [], rows: 1 };
      },
    } as unknown as AnalyticsSQLBinding;
    const res = await call(h, "GET", `https://${API}/v1/stats`, { headers: { authorization: `Bearer ${s.keyA}` }, env: { VISITS_SQL: sql } });
    const stats = await body<{ referrers: { value: string }[] }>(res);
    expect(stats.referrers.filter((r) => r.value !== "other")).toHaveLength(10);
    expect(stats.referrers.at(-1)?.value).toBe("other");
  });
});

describe("the panel's link edit", () => {
  it("refuses an emptied URL instead of saying the change was saved", async () => {
    const link = await body<{ id: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/e" }));
    const res = await panel("PATCH", `/api/links/${link.id}`, { json: { url: "" } });
    expect(res.status).toBe(400);
  });
});

describe("the app page's link list", () => {
  it("says when the origin filter isn't an origin, instead of listing every link", async () => {
    const html = await (await panel("GET", "/apps/alpha?origin=example.com")).text();
    expect(html).toContain("an origin: give the scheme and host only");
  });

  it("says when a page of links doesn't exist, instead of 'No links yet'", async () => {
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/l" });
    const html = await (await panel("GET", "/apps/alpha?cursor=bad")).text();
    expect(html).toContain("That page of links doesn");
    expect(html).not.toContain("No links yet");
  });
});

describe("plain http", () => {
  it("is sent to https with headers that keep the URL out of caches", async () => {
    const res = await call(h, "GET", `http://${SHORT}/a/some-slug`);
    expect(res.status).toBe(308);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });
});
