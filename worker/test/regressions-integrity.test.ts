// Regression tests from the adversarial reviews of the code. Each failed
// against the code it was written for, and asserts the behaviour the design
// (docs/decisions.md) promises.
//
// Round 2 (correctness and data integrity): mostly races, staged with
// hookedD1, which runs another request's write between this request's read
// and its batch.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { addOwner, ADMIN, api, API, body, call, claims, harness, hookedD1, resetDb, seed, signJwt, T0, type Harness, type Seed } from "./helpers";
import { moveIdentity, removeIdentity, revokeKey, updateApp, updateKey } from "../src/core/admin";
import { Db } from "../src/core/db";
import { deleteLink, restoreLink, updateLink } from "../src/core/links";
import type { LinkRow } from "../src/core/types";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

interface Link {
  id: string;
  slug: string | null;
  url: string | null;
  expires_at: string | null;
  note: string | null;
}

/** A panel request as `email`, optionally against another D1 (such as a hooked one). */
async function panel(method: string, path: string, opts: { json?: unknown; db?: D1Database; email?: string } = {}): Promise<Response> {
  return call(h, method, `https://${ADMIN}${path}`, {
    headers: {
      "cf-access-jwt-assertion": await signJwt(h.keys, claims(opts.email ?? "owner@example.com", h.clock.now)),
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    },
    json: opts.json,
    env: opts.db ? { DB: opts.db } : {},
  });
}

function keyActor(): { type: "key"; keyId: string; appId: string } {
  return { type: "key", keyId: s.keyAId, appId: "alpha" };
}

async function linkRow(id: string): Promise<LinkRow | null> {
  return env.DB.prepare("SELECT * FROM links WHERE id = ?").bind(id).first<LinkRow>();
}

async function auditRows(action: string): Promise<{ actor: string; target: string | null; detail: string | null }[]> {
  return (await env.DB.prepare("SELECT actor, target, detail FROM audit_log WHERE action = ? ORDER BY id").bind(action).all<{ actor: string; target: string | null; detail: string | null }>()).results;
}

/**
 * The body the panel's JavaScript (src/admin/assets.ts) sends for the PATCH
 * form whose data-api is `apiPath`, as rendered on `html`, after a person
 * changes the fields in `edit`: only the fields whose value differs from what
 * the page rendered, as the script compares with defaultValue and
 * defaultChecked.
 */
function panelForm(html: string, apiPath: string, edit: Record<string, unknown>): Record<string, unknown> {
  // The page may have other forms on the same path (such as Delete): take the PATCH one.
  const forms = [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => m[0]);
  const form = forms.find((f) => f.includes(`data-api="${apiPath}"`) && f.includes('data-method="PATCH"'));
  expect(form, `no PATCH form for ${apiPath}`).toBeDefined();
  if (form === undefined) return {};
  const rendered: Record<string, unknown> = {};
  for (const m of form.matchAll(/<input\b([^>]*?)\/?>/g)) {
    const attrs = m[1] ?? "";
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    if (!name) continue;
    const value = (/\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? "").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    rendered[name] = /\btype="checkbox"/.test(attrs) ? /\bchecked\b/.test(attrs) : value;
  }
  for (const name of Object.keys(edit)) expect(form, `the form has no field ${name}`).toContain(`name="${name}"`);
  return Object.fromEntries(Object.entries(edit).filter(([name, value]) => rendered[name] !== value));
}

// ---------------------------------------------------------------------------

describe("app updates (updateApp) require the app as they read it", () => {
  it("a rename that races a suspension leaves the app suspended", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "admin");
    // Another administrator suspends the app (say, because a key leaked) between
    // this request's read of the app and its write.
    const db = hookedD1(env.DB, async () => {
      await updateApp(new Db(env.DB), other, "alpha", { suspended: true }, T0);
    });
    const res = await panel("PATCH", "/api/apps/alpha", { json: { name: "Alpha renamed" }, db });
    const app = await env.DB.prepare("SELECT name, suspended_at FROM apps WHERE id = 'alpha'").first<{ name: string; suspended_at: number | null }>();
    const actions = (await env.DB.prepare("SELECT action FROM audit_log WHERE target = 'alpha' AND action LIKE 'app.%' ORDER BY id").all<{ action: string }>()).results.map((r) => r.action);
    // The audit log says the app was suspended and never unsuspended...
    expect(actions).toContain("app.suspend");
    expect(actions).not.toContain("app.unsuspend");
    // ...so the app must still be suspended, whatever the rename's answer was.
    expect([200, 409]).toContain(res.status);
    expect(app?.suspended_at).not.toBeNull();
    expect((await api(h, s.keyA, "GET", "/v1/me")).status).toBe(403);
  });
});

describe("panel edit forms send only what was changed", () => {
  it("renaming an app on a page opened before someone suspended it leaves it suspended", async () => {
    await addOwner("second@example.com", "adm_second000000", "admin");
    // Administrator 1 opens the app's settings.
    const page = await (await panel("GET", "/apps/alpha/settings")).text();
    // Administrator 2 suspends the app.
    expect((await panel("PATCH", "/api/apps/alpha", { json: { suspended: true }, email: "second@example.com" })).status).toBe(200);
    // Administrator 1 fixes the name and presses Save; "Record visits" was never touched.
    // The form used to send every field as the page had them, suspended: false included;
    // suspending is now a button of its own, outside this form.
    const sent = panelForm(page, "/api/apps/alpha", { name: "Alpha (photos)", analytics: true });
    expect(page.slice(page.indexOf('data-api="/api/apps/alpha"'), page.indexOf("</form>", page.indexOf('data-api="/api/apps/alpha"')))).not.toContain('name="suspended"');
    expect(sent).toEqual({ name: "Alpha (photos)" });
    expect((await panel("PATCH", "/api/apps/alpha", { json: sent })).status).toBe(200);
    const app = await env.DB.prepare("SELECT name, suspended_at FROM apps WHERE id = 'alpha'").first<{ name: string; suspended_at: number | null }>();
    expect(app?.name).toBe("Alpha (photos)");
    expect(app?.suspended_at).not.toBeNull();
  });

  it("editing a link's note on a page opened before the app changed its URL keeps the new URL", async () => {
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/v1", slug: "doc" }));
    // An administrator opens the link's page.
    const page = await (await panel("GET", `/links/${link.id}`)).text();
    // Meanwhile the app moves the link to a new URL.
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${link.id}`, { url: "https://example.com/v2" })).status).toBe(200);
    // The administrator only types a note and presses Save.
    const sent = panelForm(page, `/api/links/${link.id}`, { url: "https://example.com/v1", note: "Shelf B" });
    expect(sent).toEqual({ note: "Shelf B" });
    expect((await panel("PATCH", `/api/links/${link.id}`, { json: sent })).status).toBe(200);
    expect((await linkRow(link.id))?.url).toBe("https://example.com/v2");
  });
});

describe("a DELETE's claim is its own", () => {
  it("a delete that read an older version answers 409 when the same key changed the link in the same millisecond", async () => {
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/claim", slug: "claim" }));
    const before = await linkRow(link.id);
    // The same key's PATCH lands between the DELETE's read and its batch, with
    // the same Date.now() (Workers advance the clock only on I/O).
    const db = hookedD1(env.DB, async () => {
      const out = await updateLink(new Db(env.DB), keyActor(), before!, { note: "keep me" }, T0);
      expect(out.kind).toBe("updated");
    });
    const res = await call(h, "DELETE", `https://${API}/v1/links/${link.id}`, { headers: { authorization: `Bearer ${s.keyA}` }, env: { DB: db } });
    // decisions.md §6: "updates and deletes require version = :read_version".
    expect(await auditRows("link.delete")).toEqual([]);
    expect(res.status).toBe(409);
    expect((await linkRow(link.id))?.note).toBe("keep me");
  });
});

describe("rewrite-origin reports what it did", () => {
  it("refuses from = to, which would bump every link and log it as rewritten while reporting it as skipped", async () => {
    const a = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/one" }));
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/two", slug: "two" });
    const res = await api(h, s.keyA, "POST", "/v1/links/rewrite-origin", { from: "https://example.com", to: "https://example.com" });
    // It used to answer { updated: 0, skipped: [both, "url_taken"] }, while it
    // bumped both versions and logged both IDs as rewritten.
    expect(res.status).toBe(400);
    expect((await linkRow(a.id))?.version).toBe(1);
    expect(await auditRows("links.rewrite")).toEqual([]);
  });

  it("counts as updated only the links it moved, when a link of the page is deleted meanwhile", async () => {
    await api(h, s.keyA, "POST", "/v1/links", { url: "https://old.example.org/one" });
    const two = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://old.example.org/two", slug: "two" }));
    const row = await linkRow(two.id);
    // An administrator deletes one of the page's links between the page query and the batch.
    const db = hookedD1(env.DB, async () => {
      expect((await deleteLink(new Db(env.DB), s.owner.actor, row!, T0)).kind).toBe("deleted");
    });
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: "https://old.example.org", to: "https://new.example.org" },
      env: { DB: db },
    });
    expect(res.status).toBe(200);
    const out = await body<{ updated: number }>(res);
    const ids = (JSON.parse((await auditRows("links.rewrite"))[0]!.detail!) as { ids: string[] }).ids;
    // It used to answer updated: 2, while the audit row (rightly) listed one ID.
    expect(out.updated).toBe(ids.length);
    expect(out.updated).toBe(1);
  });
});

describe("expires_at is a real RFC 3339 timestamp", () => {
  it("refuses an instant after year 9999 in UTC, which no answer could write in RFC 3339", async () => {
    // A valid RFC 3339 input whose UTC instant is in year 10000. It used to be
    // echoed as "+010000-01-01T00:59:59.000Z", which the Python client can't
    // parse, in this answer or in any list page that contains the link.
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/far", slug: "far", expires_at: "9999-12-31T23:59:59-01:00" });
    expect(res.status).toBe(400);
    const last = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/far", slug: "far", expires_at: "9999-12-31T23:59:59Z" });
    expect((await body<Link>(last)).expires_at).toBe("9999-12-31T23:59:59.000Z");
  });

  it("refuses a calendar date that doesn't exist instead of moving it", async () => {
    const res = await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/feb", slug: "feb", expires_at: "2027-02-30T00:00:00Z" });
    // It used to answer 201, with expires_at "2027-03-02T00:00:00.000Z".
    expect(res.status).toBe(400);
    for (const bad of ["2027-02-29T00:00:00Z", "2027-01-01T24:00:00Z", "2027-01-01T00:00:60Z", "2027-01-01T00:00:00+24:00"]) {
      expect((await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/feb", slug: "feb", expires_at: bad })).status, bad).toBe(400);
    }
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/feb", slug: "feb", expires_at: "2028-02-29T00:00:00Z" })).status).toBe(201);
  });
});

describe("stats", () => {
  /** A fake analytics SQL binding: `rows` for every grouped query of `dim`, `total` for the total. */
  function fakeSql(dim: string, rows: { value: string; visits: number }[], total: number): AnalyticsSQLBinding {
    return {
      async query(q: { query: string }) {
        if (q.query.includes(`${dim} AS value`)) return { data: rows, meta: [], rows: rows.length };
        if (q.query.includes("GROUP BY")) return { data: [], meta: [], rows: 0 };
        return { data: [{ visits: total }], meta: [], rows: 1 };
      },
    } as unknown as AnalyticsSQLBinding;
  }

  it("don't list two referrer buckets called 'other'", async () => {
    // Eleven referrer values; 'other' (unparseable referrers) is one of the top ten.
    const rows = [
      { value: "other", visits: 50 },
      ...Array.from({ length: 10 }, (_, i) => ({ value: `site${i}.example.com`, visits: 10 - i })),
    ];
    const total = rows.reduce((n, r) => n + r.visits, 0);
    const res = await call(h, "GET", `https://${API}/v1/stats`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      env: { VISITS_SQL: fakeSql("blob3", rows, total) },
    });
    expect(res.status).toBe(200);
    const stats = await body<{ referrers: { value: string; visits: number }[] }>(res);
    const values = stats.referrers.map((r) => r.value);
    expect(new Set(values).size).toBe(values.length);
  });

  it("accept `to` alone when it is within the window, defaulting `from` no earlier than allowed", async () => {
    // to = 80 days ago: the default from (to - 29 days) is 109 days ago.
    const to = new Date(T0 - 80 * 86_400_000).toISOString().slice(0, 10);
    const res = await call(h, "GET", `https://${API}/v1/stats?to=${to}`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      env: { VISITS_SQL: fakeSql("blob3", [], 0) },
    });
    // It used to answer 400 "from may be at most 89 days ago", for a parameter the caller didn't send.
    expect(res.status).toBe(200);
  });
});

describe("restore", () => {
  it("leaves a generated path retired when it can't restore the link", async () => {
    const first = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/same" }));
    expect((await api(h, s.keyA, "DELETE", `/v1/links/${first.id}`)).status).toBe(204);
    // The app makes a new permanent link to the same URL, at another generated slug.
    expect((await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/same" })).status).toBe(201);
    const row = await env.DB.prepare("SELECT id FROM audit_log WHERE action = 'link.delete'").first<{ id: number }>();
    const res = await panel("POST", `/api/audit/${row!.id}/restore`, { json: {} });
    expect(res.status).toBe(409); // its URL is in use again
    // Nothing was restored, so the old slug must still be retired. The batch
    // used to un-retire it before the link insert was skipped, leaving it live.
    const path = await env.DB.prepare("SELECT retired_at FROM paths WHERE path = ?").bind(first.slug).first<{ retired_at: number | null }>();
    expect(path?.retired_at).not.toBeNull();
  });

  it("credits only the request that restored the link", async () => {
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/back", slug: "back" }));
    await api(h, s.keyA, "DELETE", `/v1/links/${link.id}`);
    const row = await env.DB.prepare("SELECT id, detail FROM audit_log WHERE action = 'link.delete'").first<{ id: number; detail: string }>();
    const other = await addOwner("second@example.com", "adm_second000000", "admin");
    // Another administrator restores the same row first, in the same millisecond.
    const d = JSON.parse(row!.detail) as Parameters<typeof restoreLink>[2];
    const db = hookedD1(env.DB, async () => {
      expect((await restoreLink(new Db(env.DB), other.actor, d, T0)).kind).toBe("created");
    });
    const res = await panel("POST", `/api/audit/${row!.id}/restore`, { json: {}, db });
    expect((await auditRows("link.restore")).map((r) => r.actor)).toEqual([`admin:${other.admin.id}`]);
    expect(res.status).toBe(409);
  });
});

describe("identity changes", () => {
  it("credit only the request that removed the identity", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "owner");
    await env.DB.prepare("INSERT INTO admin_identities (email, admin_id, added_at, added_by) VALUES ('old@example.com', 'adm_second000000', ?, NULL)").bind(T0).run();
    // The other owner removes the same identity first.
    const db = hookedD1(env.DB, async () => {
      await removeIdentity(new Db(env.DB), other, "old@example.com", T0);
    });
    // This request used to log the removal too.
    await panel("DELETE", "/api/identities/old%40example.com", { db });
    const removes = await auditRows("identity.remove");
    expect(removes.map((r) => r.actor)).toEqual([`admin:${other.admin.id}`]);
  });

  it("log each move from where the identity really was", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("mover@example.com", "adm_x00000000000", "admin");
    await addOwner("y@example.com", "adm_y00000000000", "admin");
    await addOwner("z@example.com", "adm_z00000000000", "admin");
    // The other owner moves the address to Y between this request's read and its write.
    const db = hookedD1(env.DB, async () => {
      await moveIdentity(new Db(env.DB), other, "mover@example.com", "adm_y00000000000", T0);
    });
    await panel("POST", "/api/identities/mover%40example.com/move", { json: { admin_id: "adm_z00000000000" }, db });
    const moves = (await auditRows("identity.move")).map((r) => JSON.parse(r.detail!) as { from: string; to: string });
    // Each logged move starts where the one before it ended. The second used to
    // say it moved the address from X, where it no longer was.
    for (let i = 1; i < moves.length; i++) expect(moves[i]?.from).toBe(moves[i - 1]?.to);
  });
});

describe("key updates (updateKey) require the key as they read it", () => {
  it("a label edit that races a change of allowed hosts keeps the new hosts", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "admin");
    // Another administrator narrows the key's hosts between this request's read and its write.
    const db = hookedD1(env.DB, async () => {
      await updateKey(new Db(env.DB), other, s.keyAId, { hosts: ["example.com"] }, T0);
    });
    await panel("PATCH", `/api/keys/${s.keyAId}`, { json: { label: "photos" }, db });
    const key = await env.DB.prepare("SELECT allowed_hosts FROM api_keys WHERE id = ?").bind(s.keyAId).first<{ allowed_hosts: string }>();
    // The label edit used to write back the three hosts it read, widening the key again.
    expect(JSON.parse(key!.allowed_hosts)).toEqual(["example.com"]);
  });
});

describe("adding an administrator", () => {
  it("adds nobody, and logs nothing, when the email was given to someone else meanwhile", async () => {
    const db = hookedD1(env.DB, async () => {
      // Another owner gives the address to an existing administrator first.
      await env.DB.batch([
        env.DB.prepare("INSERT INTO admins (id, name, role, created_at, created_by) VALUES ('adm_helper000000', 'Helper', 'admin', ?, NULL)").bind(T0),
        env.DB.prepare("INSERT INTO admin_identities (email, admin_id, added_at, added_by) VALUES ('new@example.com', 'adm_helper000000', ?, NULL)").bind(T0),
      ]);
    });
    const res = await panel("POST", "/api/admins", { json: { name: "New person", role: "admin", emails: ["new@example.com"] }, db });
    const orphans = await env.DB.prepare("SELECT COUNT(*) AS n FROM admins a WHERE NOT EXISTS (SELECT 1 FROM admin_identities i WHERE i.admin_id = a.id)").first<{ n: number }>();
    // It used to answer 200, with an administrator without an identity, and an admin.add row saying it had new@example.com.
    expect(await auditRows("admin.add")).toEqual([]);
    expect(orphans?.n).toBe(0);
    expect(res.status).toBe(409);
  });
});

describe("bootstrap", () => {
  it("doesn't create an owner without an identity when ADMIN_EMAILS repeats an address", async () => {
    await resetDb();
    h = await harness({ ADMIN_EMAILS: "first@example.com, First@example.com" });
    const res = await call(h, "GET", `https://${ADMIN}/`, {
      headers: { "cf-access-jwt-assertion": await signJwt(h.keys, claims("first@example.com", h.clock.now)), "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    });
    expect(res.status).toBe(200);
    const orphans = await env.DB.prepare("SELECT COUNT(*) AS n FROM admins a WHERE NOT EXISTS (SELECT 1 FROM admin_identities i WHERE i.admin_id = a.id)").first<{ n: number }>();
    expect(orphans?.n).toBe(0);
  });
});

describe("batch items whose answer from D1 was lost", () => {
  it("are reported as created when D1 committed them", async () => {
    // D1 commits the first item's batch and then the connection fails, so the
    // Worker sees an error for a write that happened.
    let failed = false;
    const flaky = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async <T>(stmts: D1PreparedStatement[]) => {
        const r = await env.DB.batch<T>(stmts);
        if (!failed) {
          failed = true;
          throw new Error("network connection lost");
        }
        return r;
      },
    } as unknown as D1Database;
    const expiring = new Date(T0 + 86_400_000).toISOString();
    const res = await call(h, "POST", `https://${API}/v1/links/batch`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { links: [{ url: "https://example.com/once", expires_at: expiring }] },
      env: { DB: flaky },
    });
    expect(res.status).toBe(200);
    const { results } = await body<{ results: { status: number }[] }>(res);
    const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM links WHERE url = 'https://example.com/once'").first<{ n: number }>();
    // A generated link with an expiry is always new: sending it again, as the
    // answer, the OpenAPI document and both clients' docs say, makes a duplicate.
    expect(results[0]?.status === 503 && made?.n === 1).toBe(false);
  });
});

describe("expiry edits", () => {
  it("accept the link's current expiry sent back with another change, even when it is near", async () => {
    const soon = new Date(T0 + 120_000).toISOString();
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/soon", slug: "soon", expires_at: soon }));
    h.clock.now = T0 + 90_000; // the expiry is now 30 s away
    const res = await api(h, s.keyA, "PATCH", `/v1/links/${link.id}`, { note: "printed", expires_at: link.expires_at });
    expect(res.status).toBe(200);
    expect((await linkRow(link.id))?.expires_at).toBe(T0 + 120_000);
    // A new expiry still has to be at least 60 s away.
    const near = new Date(T0 + 100_000).toISOString();
    expect((await api(h, s.keyA, "PATCH", `/v1/links/${link.id}`, { expires_at: near })).status).toBe(400);
  });

  it("change in the panel only when 'Keep the current expiry' was unticked", async () => {
    const later = new Date(T0 + 86_400_000).toISOString();
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/keep", slug: "keep", expires_at: later }));
    // The panel sends only what was changed: a note alone keeps the expiry.
    expect((await panel("PATCH", `/api/links/${link.id}`, { json: { note: "Shelf B" } })).status).toBe(200);
    expect((await linkRow(link.id))?.expires_at).toBe(T0 + 86_400_000);
    // Unticking the box with no new date clears it.
    expect((await panel("PATCH", `/api/links/${link.id}`, { json: { keep_expiry: false } })).status).toBe(200);
    expect((await linkRow(link.id))?.expires_at).toBeNull();
  });
});

describe("key revokes", () => {
  it("credit only the request that revoked the key, and both answer that it is revoked", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "admin");
    const db = hookedD1(env.DB, async () => {
      await revokeKey(new Db(env.DB), other, s.keyAId, T0);
    });
    const res = await panel("POST", `/api/keys/${s.keyAId}/revoke`, { json: {}, db });
    expect(res.status).toBe(200);
    expect((await auditRows("key.revoke")).map((r) => r.actor)).toEqual([`admin:${other.admin.id}`]);
  });
});
