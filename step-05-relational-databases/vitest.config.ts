import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_DB_URL } from "./test/test-db.ts";

// The D1 auth schema, read here in Node and applied inside the Workers
// runtime by test/apply-migrations.ts before the tests run.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  // pg finds its Workers socket in pg-cloudflare, which only exports it under
  // the "workerd" package condition. Wrangler's bundler (dev and deploy) uses
  // that condition already. In tests, the Workers runtime asks this Vitest
  // server to resolve packages, so it must use the same conditions, or pg
  // gets an empty stub ("CloudflareSocket is not a constructor").
  ssr: {
    resolve: {
      conditions: ["workerd", "worker", "module", "browser"],
      externalConditions: ["workerd", "worker"],
    },
  },
  test: {
    // Once per run, in Node: a fresh Postgres test database in Docker with
    // every db/migrations file applied (see test/global-setup.ts).
    globalSetup: ["./test/global-setup.ts"],
    projects: [
      {
        // The server's tests, inside the real Workers runtime (workerd),
        // using the same wrangler config as `wrangler dev` and `wrangler deploy`.
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: migrations,
                // Fixed values, so the tests never depend on your .dev.vars,
                // and never reach Neon: DATABASE_URL is the Docker test database.
                BETTER_AUTH_URL: "http://localhost:8787",
                BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
                DATABASE_URL: TEST_DB_URL,
              },
            },
          }),
        ],
        test: {
          name: "worker",
          include: ["test/*.test.ts"],
          setupFiles: ["./test/apply-migrations.ts"],
          // The first request in a run makes Vitest transform Better Auth's
          // large module tree (about 15 s on this machine); later tests take
          // milliseconds. This limit is about the test runner, not the server.
          testTimeout: 30_000,
        },
      },
      {
        // The migration runner's tests. The runner is a Node script, so its
        // tests run in Node too.
        test: {
          name: "node",
          include: ["test/node/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
    ],
  },
});
