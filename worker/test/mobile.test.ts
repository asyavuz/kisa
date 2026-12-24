// Mobile apps: the rules for identifiers and patterns, the association files, and the panel's
// changes. See docs/decisions.md §2 ("Mobile apps").

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_MOBILE_APPS } from "../src/core/mobile";
import { MAX_PATTERN_LENGTH, parseFingerprints, parseIdentifier, parsePatterns } from "../src/lib/mobile";
import { SEALED_MIN_SLUG } from "../src/lib/paths";
import { admin, ADMIN, ALIAS, API, body, brokenD1, call, harness, hookedD1, resetDb, seed, SHORT, type Harness } from "./helpers";

const OWNER = "owner@example.com";
const APPLE = "/.well-known/apple-app-site-association";
const ANDROID = "/.well-known/assetlinks.json";
const PRINT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0").toUpperCase()).join(":");
const IOS = { platform: "ios", identifier: "ABCDE12345.com.example.alpha", patterns: ["?????", "??????"] };
const DROID = { platform: "android", identifier: "com.example.alpha", fingerprints: [PRINT], patterns: ["?????"] };

let h: Harness;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  await seed(h);
});

function change(method: string, path: string, json?: unknown): Promise<Response> {
  return admin(h, OWNER, method, `/api/apps/${path}`, { json });
}

async function add(app: string, json: unknown): Promise<void> {
  const res = await change("POST", `${app}/mobile`, json);
  expect(res.status, await res.clone().text()).toBe(200);
  h.clock.now += 1;
}

const file = (path: string, host = SHORT): Promise<Response> => call(h, "GET", `https://${host}${path}`);

interface Row {
  id: string;
  app_id: string;
  identifier: string;
  patterns: string;
  fingerprints: string;
}

async function rows(): Promise<Row[]> {
  return (await env.DB.prepare("SELECT * FROM mobile_apps ORDER BY created_at, id").all<Row>()).results;
}

async function audits(): Promise<{ action: string; detail: Record<string, unknown> }[]> {
  const { results } = await env.DB.prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'mobile.%' ORDER BY id").all<{ action: string; detail: string }>();
  return results.map((r) => ({ action: r.action, detail: JSON.parse(r.detail) as Record<string, unknown> }));
}

/** Runs `before` just ahead of the change's batch, as a request that wins the race. */
async function raced(before: () => Promise<unknown>, method: string, path: string, json?: unknown): Promise<Response> {
  const real = h.env.DB;
  h.env.DB = hookedD1(real, async () => {
    await before();
  });
  try {
    return await change(method, path, json);
  } finally {
    h.env.DB = real;
  }
}

describe("identifiers, fingerprints and patterns", () => {
  it("take a team ID with a bundle ID, and a package name", () => {
    expect(parseIdentifier("ios", " ABCDE12345.com.example-1.App ")).toBe("ABCDE12345.com.example-1.App");
    expect(parseIdentifier("android", "com.example.my_app2")).toBe("com.example.my_app2");
  });

  it.each(["com.example.app", "ABCDE12345", "ABCDE12345.", "ABCDE12345.com..app", "ABCDE12345.com.*", "abcde12345.com.app", "ABCDE12345.com/app", `ABCDE12345.${"a".repeat(156)}`, 7])(
    "refuse %s as an iPhone app",
    (id) => {
      expect(parseIdentifier("ios", id)).toBeNull();
    },
  );

  it.each(["app", "com.1app", "com.example.", "com.exam-ple", "com.*", `com.${"a".repeat(252)}`, null])("refuse %s as an Android app", (id) => {
    expect(parseIdentifier("android", id)).toBeNull();
  });

  it("write fingerprints one way", () => {
    const bare = PRINT.replaceAll(":", "").toLowerCase();
    expect(parseFingerprints([bare, PRINT])).toEqual([PRINT]);
    for (const bad of [[], [PRINT.slice(3)], [`${PRINT}:00`], [PRINT.replace("00", "0G")], PRINT, Array.from({ length: 6 }, (_, i) => `0${i}`.repeat(32))]) {
      expect(parseFingerprints(bad)).toBeNull();
    }
  });

  it("keep patterns to one segment, without *, and too short for a sealed slug", () => {
    expect(parsePatterns(["?????", "P-??", "p-??"])).toEqual(["?????", "p-??"]);
    expect(MAX_PATTERN_LENGTH).toBeLessThan(SEALED_MIN_SLUG);
    expect(parsePatterns(["?".repeat(25)])).toHaveLength(1);
    for (const bad of [[], ["*"], ["a*"], ["?".repeat(26)], ["a/b"], ["a.b"], [""], [1], "?????", Array.from({ length: 11 }, (_, i) => `p${i}`)]) {
      expect(parsePatterns(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the association files", () => {
  it("name every app with its own prefix, in the order they were added", async () => {
    await add("beta", { platform: "ios", identifier: "ABCDE12345.com.example.beta", patterns: ["x-?"] });
    await add("alpha", IOS);
    await add("alpha", DROID);
    const apple = await file(APPLE);
    expect(await apple.json()).toEqual({
      applinks: {
        details: [
          { appIDs: ["ABCDE12345.com.example.beta"], components: [{ "/": "/b/x-?", caseSensitive: false }] },
          {
            appIDs: ["ABCDE12345.com.example.alpha"],
            components: [
              { "/": "/a/?????", caseSensitive: false },
              { "/": "/a/??????", caseSensitive: false },
            ],
          },
        ],
      },
    });
    expect(await (await file(ANDROID)).json()).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "com.example.alpha", sha256_cert_fingerprints: [PRINT] },
        relation_extensions: { "delegate_permission/common.handle_all_urls": { dynamic_app_link_components: [{ "/": "/a/?????" }] } },
      },
    ]);
  });

  it.each([APPLE, ANDROID])("answer %s directly, as JSON, on every short host", async (path) => {
    h.env.NOT_FOUND_URL = "https://example.com/404";
    for (const host of [SHORT, ALIAS]) {
      const res = await file(path, host);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
    expect((await call(h, "HEAD", `https://${SHORT}${path}`)).status).toBe(200);
    const post = await call(h, "POST", `https://${SHORT}${path}`);
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
    expect(h.visits.points).toHaveLength(0);
  });

  it("are empty lists when no app is set", async () => {
    expect(await (await file(APPLE)).json()).toEqual({ applinks: { details: [] } });
    expect(await (await file(ANDROID)).json()).toEqual([]);
  });

  it("keep a suspended app, whose links still redirect", async () => {
    await add("alpha", IOS);
    await add("alpha", DROID);
    expect((await change("PATCH", "alpha", { suspended: true })).status).toBe(200);
    expect(await env.DB.prepare("SELECT suspended_at FROM apps WHERE id = 'alpha'").first("suspended_at")).not.toBeNull();
    expect(await (await file(APPLE)).text()).toContain(IOS.identifier);
    expect(await (await file(ANDROID)).text()).toContain(DROID.identifier);
  });

  it("answer 503 when D1 is down", async () => {
    for (const path of [APPLE, ANDROID]) {
      const res = await call(h, "GET", `https://${SHORT}${path}`, { env: { DB: brokenD1 } });
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("are the only files there, and only on the short hosts", async () => {
    for (const path of ["/.well-known/", "/.well-known/security.txt", `${APPLE}/`, `${APPLE}.json`]) expect((await file(path)).status, path).toBe(404);
    expect((await file(APPLE, API)).status).toBe(404);
    expect((await file(APPLE, ADMIN)).status).toBe(403);
  });
});

describe("changing mobile apps in the panel", () => {
  it("adds, edits and removes one, with an audit row each", async () => {
    await add("alpha", DROID);
    const [row] = await rows();
    const id = row?.id ?? "";
    expect(id).toMatch(/^mob_[a-z2-7]{12}$/);
    const page = await (await admin(h, OWNER, "GET", "/apps/alpha/settings")).text();
    expect(page).toContain("/a/?????");
    expect(page).toContain(PRINT);

    expect((await change("PATCH", `alpha/mobile/${id}`, { patterns: ["p-??"] })).status).toBe(200);
    expect((await rows())[0]).toMatchObject({ identifier: DROID.identifier, fingerprints: JSON.stringify([PRINT]), patterns: '["p-??"]', version: 2 });
    // The same again changes nothing and records nothing.
    expect((await change("PATCH", `alpha/mobile/${id}`, { patterns: ["P-??"] })).status).toBe(200);
    expect((await change("DELETE", `alpha/mobile/${id}`)).status).toBe(200);
    expect(await rows()).toEqual([]);

    const detail = { app_id: "alpha", platform: "android", identifier: DROID.identifier, fingerprints: [PRINT], patterns: ["?????"] };
    expect(await audits()).toEqual([
      { action: "mobile.add", detail },
      { action: "mobile.update", detail: { before: detail, after: { ...detail, patterns: ["p-??"] } } },
      { action: "mobile.remove", detail: { ...detail, patterns: ["p-??"] } },
    ]);
    const log = await (await admin(h, OWNER, "GET", "/audit")).text();
    for (const words of ["Added a mobile app", "Changed a mobile app", "Removed a mobile app"]) expect(log).toContain(words);
  });

  it.each([
    [{ ...IOS, platform: "windows" }],
    [{ ...IOS, identifier: "com.example.app" }],
    [{ ...IOS, patterns: ["*"] }],
    [{ ...IOS, patterns: [] }],
    [{ ...DROID, fingerprints: undefined }],
    [{ ...DROID, fingerprints: ["12"] }],
  ])("refuses %j", async (json) => {
    expect((await change("POST", "alpha/mobile", json)).status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it("keeps an entry to its own app", async () => {
    await add("alpha", IOS);
    const id = (await rows())[0]?.id ?? "";
    expect((await change("PATCH", `beta/mobile/${id}`, { patterns: ["x"] })).status).toBe(404);
    expect((await change("DELETE", `beta/mobile/${id}`)).status).toBe(404);
    expect((await change("POST", "nobody/mobile", IOS)).status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });

  it("lets a mobile app belong to one app only", async () => {
    await add("alpha", IOS);
    const res = await change("POST", "beta/mobile", IOS);
    expect(res.status).toBe(409);
    await add("beta", { ...IOS, identifier: "ABCDE12345.com.example.beta" });
    const beta = (await rows()).find((r) => r.app_id === "beta")?.id ?? "";
    expect((await change("PATCH", `beta/mobile/${beta}`, { identifier: IOS.identifier })).status).toBe(409);
    expect((await audits()).map((a) => a.action)).toEqual(["mobile.add", "mobile.add"]);
  });

  it("holds the limit and the identifier when another request wins the race", async () => {
    const fill = (n: number) =>
      env.DB.prepare(
        `INSERT INTO mobile_apps (id, app_id, platform, identifier, fingerprints, patterns, created_at, created_by, updated_at, updated_by)
         SELECT 'mob_' || value, 'alpha', 'ios', 'ABCDE12345.n' || value, '[]', '["x"]', 0, 'a', 0, 'a' FROM json_each(?)`,
      ).bind(JSON.stringify(Array.from({ length: n }, (_, i) => i))).run();
    expect((await raced(() => fill(MAX_MOBILE_APPS), "POST", "alpha/mobile", IOS)).status).toBe(400);
    expect(await rows()).toHaveLength(MAX_MOBILE_APPS);

    await env.DB.prepare("DELETE FROM mobile_apps").run();
    await add("beta", { ...IOS, identifier: "ABCDE12345.com.example.beta" });
    const beta = (await rows())[0]?.id ?? "";
    const res = await raced(() => fill(1), "PATCH", `beta/mobile/${beta}`, { identifier: "ABCDE12345.n0" });
    expect(res.status).toBe(409);
    expect((await body<{ detail: string }>(res)).detail).toContain("already in use");
    expect(await audits()).toHaveLength(1);
  });

  it("answers 404 once someone else has removed it, even if its identifier is in use again", async () => {
    for (const [method, json] of [["DELETE", undefined], ["PATCH", { patterns: ["x"] }]] as const) {
      await env.DB.prepare("DELETE FROM mobile_apps").run();
      await add("alpha", IOS);
      const id = (await rows())[0]?.id ?? "";
      const replace = () => env.DB.prepare("UPDATE mobile_apps SET id = 'mob_another'").run();
      expect((await raced(replace, method, `alpha/mobile/${id}`, json)).status, method).toBe(404);
      expect((await rows()).map((r) => r.id)).toEqual(["mob_another"]);
    }
    expect((await audits()).map((x) => x.action)).toEqual(["mobile.add", "mobile.add"]);
  });

  it("writes nothing for a lost race or an administrator disabled meanwhile", async () => {
    await add("alpha", IOS);
    const id = (await rows())[0]?.id ?? "";
    const bump = () => env.DB.prepare("UPDATE mobile_apps SET version = version + 1").run();
    expect((await raced(bump, "PATCH", `alpha/mobile/${id}`, { patterns: ["x"] })).status).toBe(409);
    expect((await raced(bump, "DELETE", `alpha/mobile/${id}`)).status).toBe(409);
    for (const [method, path, json] of [
      ["POST", "alpha/mobile", DROID],
      ["PATCH", `alpha/mobile/${id}`, { patterns: ["x"] }],
      ["DELETE", `alpha/mobile/${id}`, undefined],
    ] as const) {
      await env.DB.prepare("UPDATE admins SET disabled_at = NULL").run();
      const disable = () => env.DB.prepare("UPDATE admins SET disabled_at = 1").run();
      expect((await raced(disable, method, path, json)).status, method).toBe(401);
    }
    expect((await rows()).map((r) => r.patterns)).toEqual(['["?????","??????"]']);
    expect(await audits()).toHaveLength(1);
  });
});

describe("visit counts of an app with a mobile app", () => {
  const NOTE = "Opens in your mobile app aren't counted here.";
  const VISITS_SQL = { query: () => Promise.resolve({ data: [], meta: [], rows: 0 }) } as unknown as AnalyticsSQLBinding;
  const html = async (path: string) => (await admin(h, OWNER, "GET", path)).text().then((t) => t.replaceAll("&#39;", "'"));
  const link = async (json: Record<string, unknown>) => {
    const res = await admin(h, OWNER, "POST", "/api/apps/alpha/links", { json: { url: "https://example.com/", ...json } });
    return (await body<{ redirect: string }>(res)).redirect;
  };

  it("say that opens in it are missing, on the app and on the links it opens", async () => {
    h.env.VISITS_SQL = VISITS_SQL;
    const matching = await link({ slug: "ab3de" });
    expect(await html("/apps/alpha/stats")).not.toContain(NOTE);
    expect(await html(matching)).not.toContain(NOTE);
    await add("alpha", IOS);
    expect(await html("/apps/alpha/stats")).toContain(NOTE);
    expect(await html(matching)).toContain(NOTE);
    for (const other of [await link({ slug: "longer-one" }), await link({}), await link({ slug: "rooty", root: true })]) {
      const page = await html(other);
      expect(page).toContain("Visits by day");
      expect(page).not.toContain(NOTE);
    }
  });
});
