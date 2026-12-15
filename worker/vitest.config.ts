import { readFileSync } from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import ts from "typescript";
import { defineConfig } from "vitest/config";

const here = import.meta.dirname;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Reads a Wrangler JSONC file, so tests can check the deployed settings. */
function readJsonc(file: string): Json {
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(path.join(here, file), "utf8"));
  if (parsed.error) throw new Error(`Could not parse ${file}`);
  return parsed.config as Json;
}

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(here, "migrations")),
          TEST_WRANGLER: { dev: readJsonc("wrangler.jsonc"), example: readJsonc("wrangler.production.example.jsonc") },
          TEST_GITIGNORE: readFileSync(path.join(here, "..", ".gitignore"), "utf8"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // The suite shares one D1 database and clears it before each test.
    fileParallelism: false,
    coverage: {
      // workerd has no V8 coverage for Vitest; Istanbul instruments the code instead.
      provider: "istanbul",
      include: ["src/**"],
      exclude: ["src/admin/generated/**"],
      // Paths relative to the repository root, so that SonarQube finds the files.
      reporter: ["text-summary", ["lcov", { projectRoot: ".." }]],
      reportsDirectory: "../reports/coverage-worker",
    },
  },
});
