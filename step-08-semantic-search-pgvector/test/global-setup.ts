// Runs once, in Node, before any test: gives the run a brand-new test
// database with every migration applied. Nothing from an earlier run
// survives, so tests never depend on leftovers.
import { Client } from "pg";
import { migrate } from "../scripts/migrator.ts";
import {
  TEST_ADMIN_URL,
  TEST_APP_PASSWORD,
  TEST_DB_NAME,
  TEST_DB_URL,
  TEST_DEDICATED_DB_NAME,
  TEST_DEDICATED_DB_URL,
  TEST_OWNER_PASSWORD,
  TEST_OWNER_ROLE,
  assertSafeTestDb,
} from "./test-db.ts";

// The shared database and the dedicated one, each built the same way.
const DATABASES = [
  { name: TEST_DB_NAME, url: TEST_DB_URL },
  { name: TEST_DEDICATED_DB_NAME, url: TEST_DEDICATED_DB_URL },
];

export default async function setup(): Promise<void> {
  for (const { url } of DATABASES) assertSafeTestDb(url);

  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  try {
    await admin.connect();
  } catch {
    throw new Error("Can't reach the test database on 127.0.0.1:54332. Start Docker Desktop, run `npm run db:test:up`, then run the tests again.");
  }
  try {
    // The owner role, like neondb_owner minus BYPASSRLS: it may create the
    // connector role (CREATEROLE), but row-level security holds it. Roles
    // belong to the whole container, so this is done once, here. Names and
    // passwords can't be query parameters; these are fixed test constants.
    const exists = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [TEST_OWNER_ROLE]);
    const attrs = "LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS NOCREATEDB NOREPLICATION";
    await admin.query(
      exists.rowCount
        ? `ALTER ROLE ${TEST_OWNER_ROLE} WITH ${attrs} PASSWORD '${TEST_OWNER_PASSWORD}'`
        : `CREATE ROLE ${TEST_OWNER_ROLE} WITH ${attrs} PASSWORD '${TEST_OWNER_PASSWORD}'`,
    );
    // pgvector (migration 008) isn't a "trusted" extension, so the owner
    // (not a superuser) can't create it. Installing it once in template1,
    // the database every CREATE DATABASE copies, gives every test database
    // it, including the ones tests make for themselves. Migration 008's
    // CREATE EXTENSION IF NOT EXISTS then finds it there. On Neon the owner
    // can create it, so the migration does it there.
    const template = new Client({ connectionString: TEST_ADMIN_URL.replace(/\/postgres$/, "/template1") });
    await template.connect();
    try {
      await template.query("CREATE EXTENSION IF NOT EXISTS vector");
    } finally {
      await template.end();
    }
    for (const { name } of DATABASES) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name} OWNER ${TEST_OWNER_ROLE}`);
    }
  } finally {
    await admin.end();
  }

  // Migrations run as the owner, as on Neon: the same files on every tenant
  // database.
  for (const { url } of DATABASES) {
    const db = new Client({ connectionString: url });
    await db.connect();
    try {
      await migrate(db, "db/migrations");
    } finally {
      await db.end();
    }
  }

  // Migration 004 creates stockroom_app without a password (it's committed
  // to git). On Neon you set one in the console; here we set a test-only one.
  const admin2 = new Client({ connectionString: TEST_ADMIN_URL });
  await admin2.connect();
  try {
    await admin2.query(`ALTER ROLE stockroom_app WITH PASSWORD '${TEST_APP_PASSWORD}'`);
  } finally {
    await admin2.end();
  }
}
