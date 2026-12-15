// Plain Node tests: unlike the Worker, the client doesn't use the Workers pool.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // Paths relative to the repository root, so that SonarQube finds the files.
      reporter: ["text-summary", ["lcov", { projectRoot: "../.." }]],
      reportsDirectory: "../../reports/coverage-ts-client",
    },
  },
});
