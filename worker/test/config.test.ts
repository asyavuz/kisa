import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const configs = Object.entries(env.TEST_WRANGLER);

describe.each(configs)("wrangler config: %s", (_, cfg) => {
  it("serves nothing on workers.dev or preview URLs", () => {
    expect(cfg.workers_dev).toBe(false);
    expect(cfg.preview_urls).toBe(false);
  });

  it("keeps invocation logs off", () => {
    expect((cfg.observability as { enabled?: boolean } | undefined)?.enabled).toBe(false);
  });

  it("uses no static assets, KV or secrets", () => {
    expect(cfg.assets).toBeUndefined();
    expect(cfg.kv_namespaces).toBeUndefined();
    expect(cfg.site).toBeUndefined();
  });

  it("binds D1 with the migrations directory", () => {
    const d1 = cfg.d1_databases as { binding: string; migrations_dir: string }[];
    expect(d1).toHaveLength(1);
    expect(d1[0]).toMatchObject({ binding: "DB", migrations_dir: "migrations" });
  });
});

describe("production example", () => {
  const cfg = env.TEST_WRANGLER.example;

  it("routes every host as a Custom Domain", () => {
    const routes = cfg.routes as { pattern: string; custom_domain?: boolean }[];
    expect(routes.length).toBeGreaterThanOrEqual(3);
    for (const r of routes) expect(r.custom_domain).toBe(true);
  });

  it("binds the analytics SQL API for stats", () => {
    expect(cfg.analytics).toEqual({ binding: "VISITS_SQL" });
  });
});

describe("repository", () => {
  it("never commits the real production config", () => {
    expect(env.TEST_GITIGNORE.split("\n")).toContain("worker/wrangler.production.jsonc");
  });
});
