// A brand-new test database owned by stockroom_owner, with every migration
// applied AS that owner, exactly as global setup builds step07_test. For
// tests that plant things or write rows and so need a database of their own.
// The roles themselves are created once per run by test/global-setup.ts.
import { Client } from "pg";
import { migrate } from "../../scripts/migrator.ts";
import { TEST_ADMIN_URL, TEST_OWNER_ROLE, assertSafeTestDb, ownerUrl } from "../test-db.ts";

export async function freshMigratedDb(name: string): Promise<void> {
  assertSafeTestDb(ownerUrl(name));
  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  await admin.connect();
  try {
    // A database name can't be a query parameter; callers pass fixed names
    // ending in _test, checked above.
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name} OWNER ${TEST_OWNER_ROLE}`);
  } finally {
    await admin.end();
  }
  const owner = new Client({ connectionString: ownerUrl(name) });
  await owner.connect();
  try {
    await migrate(owner, "db/migrations");
  } finally {
    await owner.end();
  }
}

export async function connect(url: string): Promise<Client> {
  const db = new Client({ connectionString: url });
  await db.connect();
  return db;
}
