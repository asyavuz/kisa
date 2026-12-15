#!/usr/bin/env node
// Restores access to a locked-out installation: makes the person who signs
// in with --email an active owner, creating them if needed, and writes an
// admin.recover row to the audit log. See README, "Recovering a lost owner".
//
//   node scripts/recover-owner.mjs --email you@example.com [--name "Your Name"]          # local D1
//   node scripts/recover-owner.mjs --email you@example.com --remote --yes                # the deployed D1
//
// Without --yes it only prints the SQL it would run.

import { randomInt } from "node:crypto";
import { parseArgs } from "node:util";
import { runWrangler } from "./wrangler.mjs";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    remote: { type: "boolean", default: false },
    config: { type: "string" },
    yes: { type: "boolean", default: false },
    "persist-to": { type: "string" },
  },
});

const raw = (values.email ?? "").trim();
// Printable ASCII with exactly one @: a class without @ on each side can't backtrack.
if (!/^[\x21-\x3f\x41-\x7e]+@[\x21-\x3f\x41-\x7e]+$/.test(raw) || raw.length > 254) {
  process.stderr.write("Give --email: the ASCII address the person signs in with through Cloudflare Access.\n");
  process.exit(2);
}
const email = raw.replace(/[A-Z]/g, (c) => c.toLowerCase());
const name = (values.name ?? email).trim().slice(0, 80) || email;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const id = `adm_${Array.from({ length: 12 }, () => BASE32[randomInt(32)]).join("")}`;
const now = Date.now();
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const E = q(email);

const sql = [
  // A new owner, only if no administrator has this email yet.
  `INSERT INTO admins (id, name, role, created_at, created_by) SELECT ${q(id)}, ${q(name)}, 'owner', ${now}, NULL WHERE NOT EXISTS (SELECT 1 FROM admin_identities WHERE email = ${E})`,
  `INSERT INTO admin_identities (email, admin_id, added_at, added_by) SELECT ${E}, ${q(id)}, ${now}, NULL WHERE EXISTS (SELECT 1 FROM admins WHERE id = ${q(id)}) ON CONFLICT DO NOTHING`,
  // Otherwise the existing administrator becomes an active owner.
  `UPDATE admins SET role = 'owner', disabled_at = NULL WHERE id = (SELECT admin_id FROM admin_identities WHERE email = ${E})`,
  `INSERT INTO audit_log (at, actor, identity, action, target, detail) SELECT ${now}, 'recovery', ${E}, 'admin.recover', admin_id, json_object('email', ${E}) FROM admin_identities WHERE email = ${E}`,
].join(";\n");

const where = values.remote ? "the DEPLOYED database" : "the local development database";
process.stderr.write(`This makes ${email} an active owner in ${where}.\n\n${sql};\n\n`);
if (!values.yes) {
  process.stderr.write("Nothing was changed. Run again with --yes to apply it.\n");
  process.exit(0);
}

const config = values.config ?? (values.remote ? "wrangler.production.jsonc" : "wrangler.jsonc");
const persist = !values.remote && values["persist-to"] ? ["--persist-to", values["persist-to"]] : [];
runWrangler(["d1", "execute", "DB", values.remote ? "--remote" : "--local", "-c", config, ...persist, "--command", sql], {
  stdio: "inherit",
  env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
});
process.stderr.write(`\nDone. Make sure ${email} is also allowed by the Access policy for the admin host.\n`);
