#!/usr/bin/env node
// Seeds the LOCAL D1 database used by `wrangler dev` with one app and one
// key, for trying the API and for the clients' integration tests. It never
// touches a remote database. Prints the key on stdout; everything else
// goes to stderr.
//
//   node scripts/dev-seed.mjs [--app demo] [--prefix d] [--hosts "example.com,*.example.org"]

import { createHash, randomBytes, randomInt } from "node:crypto";
import { parseArgs } from "node:util";
import { runWrangler } from "./wrangler.mjs";

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "demo" },
    prefix: { type: "string", default: "d" },
    hosts: { type: "string", default: "example.com,*.example.org" },
    "persist-to": { type: "string" },
  },
});

const app = values.app;
const prefix = values.prefix;
if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(app)) throw new Error("--app must be 1 to 32 characters from a-z, 0-9 and -");
if (!/^[a-z0-9]{1,4}$/.test(prefix)) throw new Error("--prefix must be 1 to 4 characters from a-z and 0-9");
// As src/lib/paths.ts: the Worker refuses these as prefixes.
if (["api", "www", "admin", "robots"].includes(prefix)) throw new Error(`--prefix ${prefix} is reserved`);
const hosts = values.hosts.split(",").map((h) => h.trim()).filter(Boolean);
if (hosts.length === 0 || hosts.some((h) => !/^[A-Za-z0-9*.:/-]+$/.test(h))) throw new Error("--hosts must be a comma-separated list of hosts");

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const id = Array.from({ length: 12 }, () => BASE32[randomInt(32)]).join("");
let n = BigInt(`0x${randomBytes(32).toString("hex")}`);
let secret = "";
while (n > 0n) {
  secret = BASE62[Number(n % 62n)] + secret;
  n /= 62n;
}
const key = `kisa_${id}_${secret.padStart(43, "0")}`;
const hash = createHash("sha256").update(key).digest("hex");
const now = Date.now();
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

const local = values["persist-to"] ? ["--persist-to", values["persist-to"]] : [];
const wrangler = (...args) => runWrangler([...args, ...local], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true", CI: "true" } });

wrangler("d1", "migrations", "apply", "DB", "--local");
// An app's prefix never changes: seeding an app again with another prefix is refused.
const found = wrangler("d1", "execute", "DB", "--local", "--json", "--command", `SELECT prefix FROM apps WHERE id = ${q(app)}`);
const existing = found.length > 0 ? JSON.parse(found.toString())[0]?.results?.[0]?.prefix : undefined;
if (existing !== undefined && existing !== prefix) throw new Error(`app '${app}' exists already, with the prefix ${existing}`);
wrangler(
  "d1", "execute", "DB", "--local", "--command",
  [
    `INSERT INTO apps (id, name, prefix, analytics, created_at, created_by) VALUES (${q(app)}, ${q(app)}, ${q(prefix)}, 0, ${now}, 'seed') ON CONFLICT DO NOTHING`,
    // Only if the app has this prefix, which the check above makes sure of, and once more here.
    `INSERT INTO paths (path, kind, app_id) SELECT ${q(prefix)}, 'prefix', ${q(app)} WHERE EXISTS (SELECT 1 FROM apps WHERE id = ${q(app)} AND prefix = ${q(prefix)}) ON CONFLICT DO NOTHING`,
    `INSERT INTO api_keys (id, app_id, label, key_hash, allowed_hosts, created_at, created_by) SELECT ${q(id)}, ${q(app)}, 'seed', ${q(hash)}, ${q(JSON.stringify(hosts))}, ${now}, 'seed' WHERE EXISTS (SELECT 1 FROM apps WHERE id = ${q(app)} AND prefix = ${q(prefix)})`,
  ].join("; "),
);
process.stderr.write(`Seeded app '${app}' (prefix /${prefix}/) with a key for: ${hosts.join(", ")}\n`);
process.stdout.write(`${key}\n`);
