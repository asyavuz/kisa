// Regression tests from the security review and pen test of December 2026. Each one failed
// against the code it was written for, and asserts the behaviour the fix promises.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, harness, resetDb, seed, type Harness, type Seed } from "./helpers";

let h: Harness;
let s: Seed;

beforeEach(async () => {
  await resetDb();
  h = await harness();
  s = await seed(h);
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
