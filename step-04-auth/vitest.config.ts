import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The D1 auth schema, read here in Node and applied inside the Workers
// runtime by test/apply-migrations.ts before the tests run.
const migrations = await readD1Migrations("./migrations");

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler config as `wrangler dev` and `wrangler deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Fixed values, so the tests never depend on your .dev.vars.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // The first request in a run makes Vitest transform Better Auth's large
    // module tree (about 15 s on this machine); every later test takes
    // milliseconds. A deployed Worker is one prebuilt bundle and doesn't pay
    // this, so this limit is about the test runner, not the server.
    testTimeout: 30_000,
  },
});
