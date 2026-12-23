import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_APP_URL, TEST_DB_URL, TEST_DEDICATED_APP_URL, TEST_DEDICATED_DB_URL } from "./test/test-db.ts";

// The D1 auth schema, read here in Node and applied inside the Workers
// runtime by test/apply-migrations.ts before the tests run.
const migrations = await readD1Migrations("./migrations");

// The plugin reads cloudflare.config.ts, sees the HYPERDRIVE binding and refuses to
// start without a local connection string for it. In tests that string is
// the Docker test database AS stockroom_app (a test-only password that opens
// nothing but the local container), so every test exercises the same
// least-privilege role the deployed Worker uses. Set here, for this test run
// only, it overrides whatever your shell or .env holds.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = TEST_APP_URL;
// The dedicated (enterprise) tenant database: a second Docker database, also
// as stockroom_app.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_ENTERPRISE = TEST_DEDICATED_APP_URL;

export default defineConfig({
  // pg finds its Workers socket in pg-cloudflare, which only exports it under
  // the "workerd" package condition. Cloudflare's Vite plugin (cf dev and
  // cf deploy) uses that condition already. In tests, the Workers runtime asks
  // this Vitest server to resolve packages, so it must use the same
  // conditions, or pg gets an empty stub ("CloudflareSocket is not a constructor").
  resolve: {
    // The same zod/v4 -> zod alias as vite.config.ts (see the reason there).
    // This file replaces vite.config.ts for Vitest, so the alias is repeated.
    alias: [{ find: /^zod\/v4$/, replacement: "zod" }],
  },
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
        // using the same cloudflare.config.ts as `cf dev` and `cf deploy`.
        plugins: [
          cloudflareTest({
            config: true,
            // Tests never reach a real Cloudflare resource: every binding is local.
            remoteBindings: false,
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: migrations,
                // Fixed values, so the tests never depend on your .dev.vars,
                // and never reach Neon.
                BETTER_AUTH_URL: "http://localhost:8787",
                BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
                CURSOR_SECRET: "test-only-cursor-secret-not-used-anywhere-real-0123456789",
                // Step 18: set here too, so CI (which has no .dev.vars) seals
                // confirmations the same way your machine does.
                REQUEST_STATE_KEY: "dGVzdC1vbmx5LXJlcXVlc3Qtc3RhdGUta2V5LTMyYnl0ZXMh",
                // The fake identity provider in test/fake-idp.ts (it answers
                // only inside the test run; nothing leaves the machine).
                SSO_IDP_ORIGINS: "https://idp.acme-sso.example",
                // The deterministic test embedder (src/embedding.ts), never
                // Workers AI: with remoteBindings off, a real AI call couldn't
                // be made anyway, and CI has no Cloudflare login.
                // Empty on purpose (step 20): real test-mode keys in .dev.vars must
                // never reach the tests, or start_upgrade would call Stripe.
                STRIPE_SECRET_KEY: "",
                STRIPE_WEBHOOK_SECRET: "",
                STRIPE_PRICE_PRO: "",
                STRIPE_PRICE_TEAM: "",
                EMBEDDER: "test",
                // Test-only: the owner connection, for seeding (test/owner-db.ts).
                TEST_OWNER_DB_URL: TEST_DB_URL,
                TEST_DEDICATED_OWNER_DB_URL: TEST_DEDICATED_DB_URL,
              },
              // Test-only: an env binding to the SAME UserState objects the
              // Worker reaches through exports, because cloudflare:test can
              // list objects only through an env binding (used by
              // test/reset-write-limits.ts). The deployed Worker has no such
              // binding.
              durableObjects: { USER_STATE_FOR_TESTS: "UserState" },
              // HYPERDRIVE_TENANT_ENTERPRISE is declared ONLY here for now:
              // step 14's deployed config leaves it out until its Hyperdrive
              // config exists (see cloudflare.config.ts), but the tests still
              // need a dedicated database to prove isolation.
              // Same string as above, stated again so the binding can't fall
              // back to anything else.
              hyperdrives: { HYPERDRIVE: TEST_APP_URL, HYPERDRIVE_TENANT_ENTERPRISE: TEST_DEDICATED_APP_URL },
            },
          }),
        ],
        test: {
          name: "worker",
          // test/tenancy/: the cross-tenant suite (instruction 7).
          include: ["test/*.test.ts", "test/tenancy/*.test.ts"],
          // reset-write-limits.ts: step 11's per-user write limit starts
          // fresh for each test.
          setupFiles: ["./test/apply-migrations.ts", "./test/reset-write-limits.ts", "./test/quiet-events-queue.ts"],
          // The first request in a run makes Vitest transform Better Auth's
          // large module tree (about 15 s on this machine); later tests take
          // milliseconds. This limit is about the test runner, not the server.
          testTimeout: 30_000,
          // The same for beforeAll: a file's setup signs people up and seeds
          // both databases, and with the whole suite running at once it can
          // pass Vitest's 10 s default (step 08 added more such setups).
          hookTimeout: 30_000,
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
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
