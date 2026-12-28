// Deleting an app. See docs/spec.md §2 ("Deleting an app").

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN, api, body, call, claims, harness, hookedD1, resetDb, seed, SHORT, signJwt, T0, type Harness, type Seed } from "./helpers";
import { deleteApp } from "../src/core/admin";
import { Db } from "../src/core/db";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
});

async function panel(method: string, path: string, json?: unknown, db?: D1Database): Promise<Response> {
  return call(h, method, `https://${ADMIN}${path}`, {
    headers: {
      "cf-access-jwt-assertion": await signJwt(h.keys, claims("owner@example.com", h.clock.now)),
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    },
    json,
    env: db ? { DB: db } : {},
  });
}

const remove = () => panel("DELETE", "/api/apps/alpha");
const count = (sql: string) => env.DB.prepare(sql).first<number>("n");

describe("deleting an app", () => {
  it("stops its links and keys, and leaves other apps alone", async () => {
    const mine = await body<{ short_url: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x", slug: "x" }));
    expect((await panel("POST", "/api/apps/beta/links", { url: "https://example.com/b", slug: "b" })).status).toBe(200);
    const theirs = await env.DB.prepare("SELECT path FROM links WHERE app_id = 'beta'").first<string>("path");

    const res = await remove();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ redirect: "/" });

    expect((await call(h, "GET", mine.short_url)).status).toBe(404);
    expect((await api(h, s.keyA, "GET", "/v1/me")).status).toBe(401);
    expect((await panel("GET", "/apps/alpha")).status).toBe(404);
    expect(await (await panel("GET", "/")).text()).not.toContain('href="/apps/alpha"');
    expect((await call(h, "GET", `https://${SHORT}/${theirs}`)).status).toBe(302);
    expect(await count("SELECT COUNT(*) AS n FROM paths WHERE app_id = 'alpha' AND retired_at IS NULL")).toBe(0);

    const row = await env.DB.prepare("SELECT target, detail FROM audit_log WHERE action = 'app.delete'").first<{ target: string; detail: string }>();
    expect(row?.target).toBe("alpha");
    expect(JSON.parse(row?.detail ?? "{}")).toMatchObject({ prefix: "a", links: 1, keys: 1, mobile_apps: 0 });
    expect((await panel("GET", "/audit")).status).toBe(200);
  });

  it("never gives its ID or prefix to another app", async () => {
    await remove();
    expect((await panel("POST", "/api/apps", { id: "alpha", name: "Again", prefix: "zz" })).status).toBe(409);
    expect((await panel("POST", "/api/apps", { id: "again", name: "Again", prefix: "a" })).status).toBe(409);
  });

  it("frees its root slugs for other apps", async () => {
    const root = { url: "https://example.com/", slug: "menu", root: true };
    expect((await panel("POST", "/api/apps/alpha/links", root)).status).toBe(200);
    await remove();
    expect((await panel("POST", "/api/apps/beta/links", root)).status).toBe(200);
  });

  it("answers 404 the second time, and is logged once", async () => {
    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(404);
    expect((await panel("DELETE", "/api/apps/nothing")).status).toBe(404);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'app.delete'")).toBe(1);
  });

  it("doesn't let a link deleted before it be restored", async () => {
    const link = await body<{ id: string }>(await api(h, s.keyA, "POST", "/v1/links", { url: "https://example.com/x", slug: "x" }));
    await panel("DELETE", `/api/links/${link.id}`);
    const id = await count("SELECT id AS n FROM audit_log WHERE action = 'link.delete'");
    expect(await (await panel("GET", "/audit")).text()).toContain(`/api/audit/${id}/restore`);
    await remove();
    expect(await (await panel("GET", "/audit")).text()).not.toContain(`/api/audit/${id}/restore`);
    expect((await panel("POST", `/api/audit/${id}/restore`, {})).status).toBe(404);
    expect(await count("SELECT COUNT(*) AS n FROM links")).toBe(0);
  });

  it("asks for the app's ID first", async () => {
    const html = await (await panel("GET", "/apps/alpha/settings")).text();
    const form = html.split("<form").find((f) => f.includes('data-api="/api/apps/alpha"') && f.includes('data-method="DELETE"'));
    expect(form).toContain('pattern="alpha"');
    expect(form).toContain("data-confirm=");
  });

  it.each([
    ["a chosen link", "POST", "/api/apps/alpha/links", { url: "https://example.com/late", slug: "late" }],
    ["a generated link", "POST", "/api/apps/alpha/links", { url: "https://example.com/late" }],
    ["a key", "POST", "/api/apps/alpha/keys", { allowed_hosts: ["example.com"] }],
    ["an Android app", "POST", "/api/apps/alpha/mobile", { platform: "android", identifier: "com.example.late", fingerprints: [Array(32).fill("AB").join(":")], patterns: ["?????"] }],
  ])("lets nothing in when it races %s", async (_what, method, path, json) => {
    const db = hookedD1(env.DB, () => deleteApp(new Db(env.DB), s.owner, "alpha", T0));
    expect((await panel(method, path, json, db)).status).toBe(404);
    expect(await count("SELECT (SELECT COUNT(*) FROM links) + (SELECT COUNT(*) FROM mobile_apps) + (SELECT COUNT(*) FROM api_keys WHERE app_id = 'alpha' AND revoked_at IS NULL) AS n")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM paths WHERE app_id = 'alpha' AND retired_at IS NULL")).toBe(0);
  });
});
