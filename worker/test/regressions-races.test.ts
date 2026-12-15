// Regression tests from the adversarial reviews of the code. Each failed
// against the code it was written for, and asserts the behaviour the design
// (README.md, docs/decisions.md, openapi/kisa-v1.yaml) promises.
//
// Round 3: races that leave rows alike, credit in the audit log, administrator
// changes as read, and the API's routes and order of checks.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { addIdentity, updateAdmin } from "../src/core/admin";
import { Db } from "../src/core/db";
import { updateLink } from "../src/core/links";
import type { LinkRow } from "../src/core/types";
import { addOwner, ADMIN, api, API, body, call, claims, harness, hookedD1, resetDb, seed, signJwt, T0, type Harness, type Seed } from "./helpers";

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

/** A D1 database that commits the first batch and then fails to answer it. */
function lostAnswerD1(): D1Database {
  let failed = false;
  return {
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
}

describe("an owner's own sign-in identity", () => {
  it("can't be moved to another administrator, as it can't be removed", async () => {
    await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    // README: "An owner can't disable or demote themselves, or remove the
    // identity they're signed in with." Moving it away does both: the owner's
    // next request signs in as the helper, and their owner account has no
    // identity left. The panel offers Move on that row, with no confirmation.
    const res = await panel("POST", "/api/identities/owner%40example.com/move", { json: { admin_id: "adm_helper000000" } });
    const row = await env.DB.prepare("SELECT admin_id FROM admin_identities WHERE email = 'owner@example.com'").first<{ admin_id: string }>();
    expect(row?.admin_id).toBe("adm_owner0000000");
    expect(res.status).toBe(403);
  });
});

describe("batch items with a chosen slug whose answer from D1 was lost", () => {
  it("are reported as created when D1 committed them", async () => {
    const res = await call(h, "POST", `https://${API}/v1/links/batch`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { links: [{ url: "https://example.com/lost", slug: "lost" }, { url: "https://example.com/next", slug: "next" }] },
      env: { DB: lostAnswerD1() },
    });
    expect(res.status).toBe(200);
    const { results } = await body<{ results: { status: number }[] }>(res);
    const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM links WHERE url = 'https://example.com/lost'").first<{ n: number }>();
    expect(made?.n).toBe(1);
    // decisions.md §4: "before an item gets 503, the Worker looks for the link
    // it was creating, and answers 201 if the link is there." Only generated
    // links do; this item gets 503, and the next one "Not attempted".
    expect(results[0]?.status).toBe(201);
  });
});

describe("a PATCH that lost a race to an identical PATCH", () => {
  it("isn't credited, and answers 409", async () => {
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/twice", slug: "twice" }));
    const before = await linkRow(link.id);
    // The same key sends the same change twice (a client retry, or two
    // workers), and both read version 1 in the same millisecond. The other
    // one's write lands first.
    const db = hookedD1(env.DB, async () => {
      expect((await updateLink(new Db(env.DB), keyActor(), before!, { note: "Shelf B" }, T0)).kind).toBe("updated");
    });
    const res = await call(h, "PATCH", `https://${API}/v1/links/${link.id}`, { headers: { authorization: `Bearer ${s.keyA}` }, json: { note: "Shelf B" }, env: { DB: db } });
    expect((await linkRow(link.id))?.version).toBe(2);
    // decisions.md §6: a request that lost a race changes nothing, isn't
    // credited, and answers 409 edit_conflict. Both rows are alike, so only
    // changes() straight after the UPDATE tells the two requests apart.
    expect(await auditRows("link.update")).toHaveLength(1);
    expect(res.status).toBe(409);
  });
});

describe("rewrite-origin's audit row", () => {
  it("lists only the links this call moved, not a same-key PATCH that moved one meanwhile", async () => {
    const link = await body<Link>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://old.example.org/one", slug: "one" }));
    const before = await linkRow(link.id);
    // The same key's PATCH moves the link to the new origin between the
    // rewrite's page query and its batch, in the same millisecond.
    const db = hookedD1(env.DB, async () => {
      const dest = { href: "https://new.example.org/one", origin: "https://new.example.org", host: "new.example.org" };
      expect((await updateLink(new Db(env.DB), keyActor(), before!, { dest }, T0)).kind).toBe("updated");
    });
    const res = await call(h, "POST", `https://${API}/v1/links/rewrite-origin`, {
      headers: { authorization: `Bearer ${s.keyA}` },
      json: { from: "https://old.example.org", to: "https://new.example.org" },
      env: { DB: db },
    });
    expect(res.status).toBe(200);
    expect((await body<{ updated: number }>(res)).updated).toBe(0);
    // decisions.md §4: "updated counts the links this call moved, which are
    // also the ones its audit row lists". It moved none, yet a links.rewrite
    // row credits it with the PATCH's link.
    expect(await auditRows("links.rewrite")).toEqual([]);
  });
});

describe("unsupported methods on fixed paths under /v1/links/", () => {
  it.each([
    ["GET", "/v1/links/batch"],
    ["DELETE", "/v1/links/batch"],
    ["GET", "/v1/links/rewrite-origin"],
    ["PATCH", "/v1/links/rewrite-origin"],
  ])("%s %s answers 405 with Allow: POST", async (method, path) => {
    // openapi/kisa-v1.yaml: any endpoint answers "405 (with Allow) for an
    // unsupported method". These match /v1/links/:id first and answer 404.
    const res = await api(h, s.keyA, method, path, method === "PATCH" ? { note: "x" } : undefined);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });
});

describe("the order of checks on PATCH /v1/links/{id}", () => {
  it("checks the body's Content-Type before running the handler", async () => {
    // decisions.md §3, order of checks: "5. Check Content-Type and size, then
    // parse and validate the body. 6. Run the handler." The handler's link
    // lookup runs first, so this answers 404 (after a D1 read) instead of 415.
    const res = await call(h, "PATCH", `https://${API}/v1/links/lnk_aaaaaaaaaaaa`, {
      headers: { authorization: `Bearer ${s.keyA}`, "content-type": "text/plain" },
      body: "note=x",
    });
    expect(res.status).toBe(415);
  });
});

describe("adding an identity", () => {
  it("credits only the owner who added it", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    // Another owner adds the same address to the same administrator first, in the same millisecond.
    const db = hookedD1(env.DB, async () => {
      await addIdentity(new Db(env.DB), other, "adm_helper000000", "helper@other.example", T0);
    });
    await panel("POST", "/api/admins/adm_helper000000/identities", { json: { email: "helper@other.example" }, db });
    const added = await env.DB.prepare("SELECT added_by FROM admin_identities WHERE email = 'helper@other.example'").first<{ added_by: string }>();
    expect(added?.added_by).toBe("adm_second000000");
    // The audit condition checks email, administrator and time, not who added it.
    expect((await auditRows("identity.add")).map((r) => r.actor)).toEqual(["admin:adm_second000000"]);
  });
});

describe("administrator changes (updateAdmin) require the administrator as read", () => {
  it("a disable that lost to another owner's disable doesn't re-date it or log it again", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    const earlier = T0 - 5_000;
    // Another owner disables the helper between this request's read and its write.
    // This needs no shared millisecond.
    const db = hookedD1(env.DB, async () => {
      await updateAdmin(new Db(env.DB), other, "adm_helper000000", { disabled: true }, earlier);
    });
    const res = await panel("PATCH", "/api/admins/adm_helper000000", { json: { disabled: true }, db });
    const row = await env.DB.prepare("SELECT disabled_at FROM admins WHERE id = 'adm_helper000000'").first<{ disabled_at: number }>();
    expect(row?.disabled_at).toBe(earlier);
    expect((await auditRows("admin.disable")).map((r) => r.actor)).toEqual(["admin:adm_second000000"]);
    // The helper is disabled, as this request asked, so it answers 200, as a racing key revoke does.
    expect(res.status).toBe(200);
  });

  it("a rename logs the name it replaced", async () => {
    const other = await addOwner("second@example.com", "adm_second000000", "owner");
    await addOwner("helper@example.com", "adm_helper000000", "admin");
    const db = hookedD1(env.DB, async () => {
      await updateAdmin(new Db(env.DB), other, "adm_helper000000", { name: "Helper One" }, T0);
    });
    await panel("PATCH", "/api/admins/adm_helper000000", { json: { name: "Helper Two" }, db });
    const renames = (await auditRows("admin.rename")).map((r) => JSON.parse(r.detail!) as { from: string; to: string });
    // Each logged rename starts where the one before it ended. The second used
    // to say it renamed "helper@example.com", a name the row no longer had.
    for (let i = 1; i < renames.length; i++) expect(renames[i]?.from).toBe(renames[i - 1]?.to);
    expect(renames.length).toBeGreaterThan(0);
  });
});
