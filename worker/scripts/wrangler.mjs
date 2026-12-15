// Runs the Wrangler installed with the repository, with the Node that runs the script: no program
// is looked up in PATH.

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const wranglerJs = join(dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin", "wrangler.js");

/**
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} options
 */
export function runWrangler(args, options) {
  return execFileSync(process.execPath, [wranglerJs, ...args], options);
}
