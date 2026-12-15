// Regression tests from the adversarial reviews of the code. Each failed
// against the code it was written for, and asserts the behaviour the design
// (docs/decisions.md) promises.
//
// Round 1 (security).

import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { Db } from "../src/core/db";
import { deleteLink } from "../src/core/links";
import type { LinkRow } from "../src/core/types";
import { parseAllowEntry, urlAllowed } from "../src/lib/urls";
import { admin, ADMIN, API, body, call, claims, harness, hookedD1, resetDb, seed, signJwt, SHORT, T0, type Harness, type Seed } from "./helpers";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

/** A D1 wrapper that adds up meta.rows_read for every statement and batch. */
function meteredD1(real: D1Database, meter: { rowsRead: number }): D1Database {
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
async function bulkLinks(n: number): Promise<void> {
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

describe("D1 read quota (a key must not be able to burn the shared daily read cap)", () => {
  it("rewrite-origin reads rows in proportion to its page, not to every link on the origin", async () => {
    await bulkLinks(1500);
    const meter = { rowsRead: 0 };
    // `after` beyond every ID: nothing to rewrite, so nothing should need reading.
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: "https://example.com", to: "https://new.example.org", after: "lnk_zzzzzzzzzzzz" },
      env: { DB: meteredD1(env.DB, meter) },
    });
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ updated: 0, skipped: [], next: null });
    // A cheap call (auth plus one indexed seek) reads a handful of rows. Today
    // the page query scans every (alpha, https://example.com) index entry and
    // sorts them by ID, so 10 calls a minute read 10 x N rows.
    expect(meter.rowsRead).toBeLessThan(500);
  });
});

describe("guarded writes on DELETE /v1/links/{id}", () => {
  it("answers 401 and writes nothing when the key was revoked and the link deleted by someone else meanwhile", async () => {
    const created = await body<{ id: string }>(await call(h, "POST", `https://${API}/v1/links`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { url: "https://example.com/race-delete", slug: "race-delete" },
    }));
    const row = await env.DB.prepare("SELECT * FROM links WHERE id = ?").bind(created.id).first<LinkRow>();
    const db = hookedD1(env.DB, async () => {
      // Meanwhile, an administrator revokes the key and deletes the link.
      await env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(T0, s.keyAId).run();
      await deleteLink(new Db(env.DB), s.owner.actor, row!, T0);
    });
    const res = await call(h, "DELETE", `https://${API}/v1/links/${created.id}`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      env: { DB: db },
    });
    const deletes = await env.DB.prepare("SELECT actor FROM audit_log WHERE action = 'link.delete' ORDER BY id").all<{ actor: string }>();
    // Only the administrator deleted the link; the revoked key must not be credited with it.
    expect.soft(deletes.results.map((r) => r.actor)).toEqual([`admin:${s.owner.admin.id}`]);
    expect(res.status).toBe(401);
  });
});

describe("a repeated DELETE", () => {
  it("answers 404 to the request that lost, and credits only the one that deleted", async () => {
    const created = await body<{ id: string }>(await call(h, "POST", `https://${API}/v1/links`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { url: "https://example.com/twice", slug: "twice" },
    }));
    const row = await env.DB.prepare("SELECT * FROM links WHERE id = ?").bind(created.id).first<LinkRow>();
    // The same key's other request deletes the link first.
    const db = hookedD1(env.DB, async () => {
      await deleteLink(new Db(env.DB), { type: "key", keyId: s.keyAId, appId: "alpha" }, row!, T0);
    });
    const res = await call(h, "DELETE", `https://${API}/v1/links/${created.id}`, { headers: { authorization: `Bearer ${s.keyA}` }, env: { DB: db } });
    expect(res.status).toBe(404);
    const deletes = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'link.delete' AND target = ?").bind(created.id).first<{ n: number }>();
    expect(deletes?.n).toBe(1);
    const path = await env.DB.prepare("SELECT retired_at FROM paths WHERE path = 'a/twice'").first<{ retired_at: number | null }>();
    expect(path?.retired_at).not.toBeNull();
  });
});

describe("allowlist wildcards over hosting domains", () => {
  // s3.amazonaws.com and blob.core.windows.net are on the Public Suffix List
  // (private section): anyone can create <bucket>.s3.amazonaws.com. A
  // wildcard's subtree can't be checked for such suffixes when it is saved, so
  // the match checks that the wildcard's base is the destination's registrable
  // domain or below it.
  it.each([
    ["*.amazonaws.com", "https://strangers-bucket.s3.amazonaws.com/payload.exe"],
    ["*.core.windows.net", "https://someone.blob.core.windows.net/file"],
  ])("%s doesn't reach %s, a name under a public suffix that anyone can register", (entry, url) => {
    const e = parseAllowEntry(entry, new Set([SHORT]));
    expect(e).not.toBeNull();
    expect(urlAllowed([e!], url)).toBe(false);
  });

  it.each([
    ["*.example.com", "https://a.b.example.com/x"],
    ["*.b.example.co.uk", "https://x.b.example.co.uk/"],
    ["*.amazonaws.com", "https://my-service.amazonaws.com/"],
  ])("%s still reaches %s, under the same registrant", (entry, url) => {
    expect(urlAllowed([parseAllowEntry(entry, new Set([SHORT]))!], url)).toBe(true);
  });

  it("don't let a key put the short domain in front of someone else's S3 bucket", async () => {
    const res = await admin(h, "owner@example.com", "POST", "/api/apps/alpha/keys", { json: { allowed_hosts: ["*.amazonaws.com"] } });
    if (res.status === 200) {
      const { secret } = await body<{ secret: string }>(res);
      const link = await call(h, "POST", `https://${API}/v1/links`, {
        headers: { authorization: `Bearer ${secret}` },
        json: { url: "https://strangers-bucket.s3.amazonaws.com/payload.exe" },
      });
      expect(link.status).toBe(403);
    } else {
      expect(res.status).toBe(400);
    }
  });
});

describe("request body limits", () => {
  it("stop reading an API body once it passes 16 KiB, even without Content-Length", async () => {
    let pulled = 0;
    const total = 4 * 1024 * 1024;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(ctrl) {
          if (pulled >= total) {
            ctrl.close();
            return;
          }
          pulled += chunk.byteLength;
          ctrl.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request(`https://${API}/v1/links`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.keyA}`, "content-type": "application/json" },
      body: stream,
    });
    const ctx = createExecutionContext();
    const res = await h.handler.fetch!(req as Request<unknown, IncomingRequestCfProperties>, h.env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(413);
    // Today the whole 4 MiB (up to the platform's 100 MB) is buffered before the size check.
    expect(pulled).toBeLessThanOrEqual(256 * 1024);
  });
});

describe("admin request body limits", () => {
  it("stop reading a panel body once it passes 64 KiB, even without Content-Length", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(ctrl) {
          if (pulled >= 4 * 1024 * 1024) {
            ctrl.close();
            return;
          }
          pulled += chunk.byteLength;
          ctrl.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const res = await call(h, "POST", `https://${ADMIN}/api/apps`, {
      headers: {
        "cf-access-jwt-assertion": await signJwt(h.keys, claims("owner@example.com", h.clock.now)),
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
        "content-type": "application/json",
      },
      body: stream,
    });
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThanOrEqual(256 * 1024);
  });
});

describe("guarded writes in the admin panel", () => {
  it("answer 401 or 403, not 200, when the administrator was disabled before the write", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO admins (id, name, role, created_at, created_by) VALUES ('adm_helper000000', 'Helper', 'admin', ?, NULL)").bind(T0),
      env.DB.prepare("INSERT INTO admin_identities (email, admin_id, added_at, added_by) VALUES ('helper@example.com', 'adm_helper000000', ?, NULL)").bind(T0),
    ]);
    const db = hookedD1(env.DB, async () => {
      await env.DB.prepare("UPDATE admins SET disabled_at = ? WHERE id = 'adm_helper000000'").bind(T0).run();
    });
    const res = await call(h, "POST", `https://${ADMIN}/api/keys/${s.keyAId}/revoke`, {
      headers: {
        "cf-access-jwt-assertion": await signJwt(h.keys, claims("helper@example.com", h.clock.now)),
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
      },
      json: {},
      env: { DB: db },
    });
    const key = await env.DB.prepare("SELECT revoked_at FROM api_keys WHERE id = ?").bind(s.keyAId).first<{ revoked_at: number | null }>();
    expect(key?.revoked_at).toBeNull(); // the guard held: nothing was written
    // ...but the panel reports success, so the person believes the key is revoked.
    expect([401, 403]).toContain(res.status);
  });
});

describe("batch (found on the way)", () => {
  it("creates all 20 links of a full batch, as the design promises", async () => {
    const links = Array.from({ length: 20 }, (_, i) => ({ url: `https://example.com/full/${i}` }));
    const res = await call(h, "POST", `https://${API}/v1/links/batch`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { links } });
    expect(res.status).toBe(200);
    const { results } = await body<{ results: { status: number }[] }>(res);
    expect(results.map((r) => r.status)).toEqual(Array.from({ length: 20 }, () => 201));
  });
});
