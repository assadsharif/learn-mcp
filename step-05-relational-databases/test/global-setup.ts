// Runs once, in Node, before any test: gives the run a brand-new test
// database with every migration applied. Nothing from an earlier run
// survives, so tests never depend on leftovers.
import { Client } from "pg";
import { migrate } from "../scripts/migrator.ts";
import { TEST_ADMIN_URL, TEST_DB_NAME, TEST_DB_URL, assertSafeTestDb } from "./test-db.ts";

export default async function setup(): Promise<void> {
  assertSafeTestDb(TEST_DB_URL);

  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  try {
    await admin.connect();
  } catch {
    throw new Error("Can't reach the test database on 127.0.0.1:54329. Start Docker Desktop, run `npm run db:test:up`, then run the tests again.");
  }
  try {
    // A database name can't be a query parameter; it is a fixed constant
    // checked by assertSafeTestDb above, never input.
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }

  const db = new Client({ connectionString: TEST_DB_URL });
  await db.connect();
  try {
    await migrate(db, "db/migrations");
  } finally {
    await db.end();
  }
}
