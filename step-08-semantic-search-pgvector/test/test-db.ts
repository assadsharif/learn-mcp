// Where the tests' database lives: the Docker container from
// docker-compose.test.yml, never Neon. These credentials are test-only and
// open nothing but that local container.
//
// Three roles, the same three a real deployment has:
//   test            the container's SUPERUSER. It skips row-level security,
//                   like a role with BYPASSRLS. Tests use it only to create
//                   databases, to plant things, and as the "role that
//                   bypasses row-level security" the query check needs.
//   stockroom_owner the OWNER: runs migrations and seeds, like neondb_owner on
//                   Neon, but WITHOUT BYPASSRLS, so FORCE ROW LEVEL SECURITY
//                   really holds it and the tests prove the scripts set the
//                   company. (neondb_owner has BYPASSRLS; see NOTES.md.)
//   stockroom_app   the connector role from migration 004, which the Worker
//                   uses (through the HYPERDRIVE binding in tests).
export const TEST_DB_NAME = "step08_test";
export const TEST_ADMIN_URL = "postgres://test:test@127.0.0.1:54332/postgres";

export const TEST_OWNER_ROLE = "stockroom_owner";
export const TEST_OWNER_PASSWORD = "stockroom-owner-test-only";
// Migration 004 sets no password for stockroom_app, so global setup gives it
// this test-only one, just as you do by hand on each Neon branch.
export const TEST_APP_PASSWORD = "stockroom-app-test-only";

export const ownerUrl = (db: string) => `postgres://${TEST_OWNER_ROLE}:${TEST_OWNER_PASSWORD}@127.0.0.1:54332/${db}`;
export const appUrl = (db: string) => `postgres://stockroom_app:${TEST_APP_PASSWORD}@127.0.0.1:54332/${db}`;
export const bypassUrl = (db: string) => `postgres://test:test@127.0.0.1:54332/${db}`;

// The owner of step08_test: runs migrations and seeds.
export const TEST_DB_URL = ownerUrl(TEST_DB_NAME);
export const TEST_APP_URL = appUrl(TEST_DB_NAME);
// The superuser on step08_test: skips row-level security. Test-only.
export const TEST_BYPASS_URL = bypassUrl(TEST_DB_NAME);

// The second tenant database (step 07): what a dedicated (enterprise)
// company's own Neon database is in production. Built by global setup with
// the very same migrations, and reached through the second Hyperdrive
// binding, HYPERDRIVE_TENANT_ENTERPRISE.
export const TEST_DEDICATED_DB_NAME = "step08_dedicated_test";
export const TEST_DEDICATED_DB_URL = ownerUrl(TEST_DEDICATED_DB_NAME);
export const TEST_DEDICATED_APP_URL = appUrl(TEST_DEDICATED_DB_NAME);

// The guard every reset goes through. Wiping a database is only allowed when
// it is on this computer AND its name says it is a test database, so a
// mistake in a config file can never wipe a Neon branch.
export function assertSafeTestDb(url: string): void {
  const u = new URL(url);
  const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  const name = u.pathname.slice(1);
  if (!local || !name.endsWith("_test")) {
    throw new Error(`Refusing to reset ${u.hostname}/${name}: tests only reset a local database whose name ends in _test.`);
  }
}
