// Where the tests' database lives: the Docker container from
// docker-compose.test.yml, never Neon. These credentials are test-only and
// open nothing but that local container.
export const TEST_DB_NAME = "step05_test";
export const TEST_ADMIN_URL = "postgres://test:test@127.0.0.1:54329/postgres";
export const TEST_DB_URL = `postgres://test:test@127.0.0.1:54329/${TEST_DB_NAME}`;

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
