import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { isIcon, MAX_ICON_BYTES } from "../src/core/icons";
import { addOwner, admin, call, harness, resetDb, seed, ADMIN, type Harness } from "./helpers";

const OWNER = "owner@example.com";
let h: Harness;
let app: string;

/** A PNG in form only: the header, one chunk of data and the end. The checksums aren't looked at. */
function png(side = 144, filler = 10, after = 0): Uint8Array {
  const out = new Uint8Array(8 + 25 + 12 + filler + 12 + after);
  const view = new DataView(out.buffer);
  const chunk = (at: number, length: number, name: string): void => {
    view.setUint32(at, length);
    out.set(new TextEncoder().encode(name), at + 4);
  };
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  chunk(8, 13, "IHDR");
  view.setUint32(16, side);
  view.setUint32(20, side);
  chunk(33, filler, "IDAT");
  chunk(45 + filler, 0, "IEND");
  return out;
}

const base64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const b of bytes) text += String.fromCodePoint(b);
  return btoa(text);
};
const put = (icon: unknown, id = app) => admin(h, OWNER, "PUT", `/api/apps/${id}/icon`, { json: { icon } });
const src = async (path: string): Promise<string | undefined> => /<img src="(\/apps\/[^"]+\/icon\/[0-9a-f]{16})"/.exec(await (await admin(h, OWNER, "GET", path)).text())?.[1];
const actions = async () => (await env.DB.prepare("SELECT action FROM audit_log WHERE action LIKE 'app.icon%' ORDER BY id").all<{ action: string }>()).results.map((r) => r.action);

beforeEach(async () => {
  await resetDb();
  h = await harness();
  await addOwner();
  await seed(h);
  app = (await env.DB.prepare("SELECT id FROM apps LIMIT 1").first<{ id: string }>())?.id ?? "";
});

describe("an app's own icon", () => {
  it("replaces the emblem, is served as it was sent, and gives way to the emblem again", async () => {
    expect(await src("/")).toBeUndefined();
    expect((await put(base64(png()))).status).toBe(200);
    const first = await src("/");
    expect(await src(`/apps/${app}/settings`)).toBe(first);
    const res = await admin(h, OWNER, "GET", first ?? "");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toMatch(/^private,/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png());

    expect((await put(base64(png(144, 20)))).status).toBe(200);
    expect(await src("/")).not.toBe(first);
    expect((await admin(h, OWNER, "GET", first ?? "")).status).toBe(404);

    expect((await admin(h, OWNER, "DELETE", `/api/apps/${app}/icon`)).status).toBe(200);
    expect(await src("/")).toBeUndefined();
    expect((await admin(h, OWNER, "DELETE", `/api/apps/${app}/icon`)).status).toBe(404);
    expect(await actions()).toEqual(["app.icon_set", "app.icon_set", "app.icon_remove"]);
  });

  it("takes the largest picture allowed, and nothing larger", async () => {
    const largest = png(144, MAX_ICON_BYTES - 57);
    expect(largest).toHaveLength(MAX_ICON_BYTES);
    expect((await put(base64(largest))).status).toBe(200);
    expect(isIcon(png(144, MAX_ICON_BYTES - 56))).toBe(false);
  });

  it("refuses anything but a PNG of its size, and stores nothing", async () => {
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
    const unfinished = png().subarray(0, 50);
    for (const bad of [undefined, null, 7, "", "not base64!", base64(svg), base64(png(145)), base64(png(144, 10, 4)), base64(unfinished)]) {
      expect((await put(bad)).status).toBe(400);
    }
    expect((await put(base64(png()), "no-such-app")).status).toBe(404);
    expect(await actions()).toEqual([]);
    expect(await env.DB.prepare("SELECT app_id FROM app_icons").first()).toBeNull();
  });

  it("is shown and changed only by administrators, from the panel itself", async () => {
    await put(base64(png()));
    const at = (await src("/")) ?? "";
    expect((await call(h, "GET", `https://${ADMIN}${at}`, { headers: { "sec-fetch-site": "same-origin" } })).status).toBe(403);
    expect((await admin(h, OWNER, "PUT", `/api/apps/${app}/icon`, { json: { icon: base64(png(144, 30)) }, headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(await src("/")).toBe(at);
  });
});
