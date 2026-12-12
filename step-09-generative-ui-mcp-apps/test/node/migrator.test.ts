// The migration runner, tested against real Postgres (the Docker test
// container), because only a real database can show that a failed file
// truly rolls back. Each test gets its own empty database, so tests can't
// affect each other or the step09_test database the server tests use.
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { checksumOf, migrate, MigrationError, status } from "../../scripts/migrator.ts";
import { TEST_ADMIN_URL, assertSafeTestDb } from "../test-db.ts";

const GOOD = "test/fixtures/good";
const BROKEN = "test/fixtures/broken";

let counter = 0;
const open: Client[] = [];

// A brand-new empty database for one test, and a client connected to it.
// The database's URL is kept so a test can open a second connection to it.
const urls = new WeakMap<Client, string>();

async function connect(url: string): Promise<Client> {
  const db = new Client({ connectionString: url });
  await db.connect();
  open.push(db);
  urls.set(db, url);
  return db;
}

async function freshDb(): Promise<Client> {
  const name = `step09_migrator_${process.pid}_${++counter}_test`;
  const url = TEST_ADMIN_URL.replace(/\/postgres$/, `/${name}`);
  assertSafeTestDb(url);
  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  return connect(url);
}

async function tableExists(db: Client, table: string): Promise<boolean> {
  const { rows } = await db.query<{ t: string | null }>("SELECT to_regclass($1) AS t", [table]);
  return rows[0]?.t !== null;
}

async function ledger(db: Client): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
  return rows.map((r) => r.name);
}

// A writable copy of a fixture folder, so a test can "edit" a file.
async function copyOf(dir: string): Promise<string> {
  const target = await mkdtemp(join(tmpdir(), "step09-migrations-"));
  await cp(dir, target, { recursive: true });
  return target;
}

afterEach(async () => {
  while (open.length) await open.pop()!.end();
});

describe("migration runner", () => {
  it("applies the files in order and records each one", async () => {
    const db = await freshDb();
    const result = await migrate(db, GOOD);
    expect(result.applied).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
    expect(await ledger(db)).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
    // 002 added a column to the table 001 made, so the order was right.
    await db.query("INSERT INTO shops (shop_id, name, city) VALUES (1, 'Karachi Foods', 'Karachi')");
  });

  it("applies nothing on a second run", async () => {
    const db = await freshDb();
    await migrate(db, GOOD);
    const again = await migrate(db, GOOD);
    expect(again.applied).toEqual([]);
    expect(again.skipped).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
  });

  it("applies only the new file when one is added later", async () => {
    const db = await freshDb();
    const dir = await copyOf(GOOD);
    await migrate(db, dir);
    await writeFile(join(dir, "003_add_phone.sql"), "ALTER TABLE shops ADD COLUMN phone text;\n");
    const later = await migrate(db, dir);
    expect(later.applied).toEqual(["003_add_phone.sql"]);
  });

  it("refuses to run when an applied file has been edited, and changes nothing", async () => {
    const db = await freshDb();
    const dir = await copyOf(GOOD);
    await migrate(db, dir);
    await writeFile(join(dir, "001_create_shops.sql"), "CREATE TABLE shops (shop_id bigint PRIMARY KEY);\n");
    await writeFile(join(dir, "003_add_phone.sql"), "ALTER TABLE shops ADD COLUMN phone text;\n");
    await expect(migrate(db, dir)).rejects.toThrow(/001_create_shops\.sql has changed since it was applied/);
    // The new 003 did not run either: an edited old file stops the whole run.
    expect(await ledger(db)).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
    expect((await status(db, dir)).find((l) => l.name === "001_create_shops.sql")?.state).toBe("edited after it was applied");
  });

  it("rolls back a failing file completely and records nothing for it", async () => {
    const db = await freshDb();
    const error = await migrate(db, BROKEN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as Error).message).toMatch(/002_add_customers_with_typo\.sql failed and was rolled back/);
    // 001 had already committed, so it stays. 002's first statement worked,
    // but the transaction undid it when the second statement failed.
    expect(await tableExists(db, "shops")).toBe(true);
    expect(await tableExists(db, "customers")).toBe(false);
    expect(await ledger(db)).toEqual(["001_create_shops.sql"]);
  });

  it("refuses files with their own BEGIN or COMMIT, and badly named files", async () => {
    const withCommit = await mkdtemp(join(tmpdir(), "step09-migrations-"));
    await writeFile(join(withCommit, "001_x.sql"), "BEGIN;\nCREATE TABLE x (id int);\nCOMMIT;\n");
    const db = await freshDb();
    await expect(migrate(db, withCommit)).rejects.toThrow(/remove BEGIN\/COMMIT/);

    // A PL/pgSQL block's own BEGIN ... END is fine: it isn't a transaction.
    const withBlock = await mkdtemp(join(tmpdir(), "step09-migrations-"));
    await writeFile(join(withBlock, "001_x.sql"), "CREATE TABLE x (id int);\nDO $$\nBEGIN\n  PERFORM 1;\nEND $$;\n");
    expect((await migrate(db, withBlock)).applied).toEqual(["001_x.sql"]);

    const badName = await mkdtemp(join(tmpdir(), "step09-migrations-"));
    await writeFile(join(badName, "create_x.sql"), "CREATE TABLE x (id int);\n");
    await expect(migrate(db, badName)).rejects.toThrow(/must be named like 001_/);
  });

  it("lets two runs at the same moment apply each file exactly once", async () => {
    const first = await freshDb();
    const second = await connect(urls.get(first)!);
    const [a, b] = await Promise.all([migrate(first, GOOD), migrate(second, GOOD)]);
    // Between them, each file was applied once; whoever lost the race skipped it.
    expect([...a.applied, ...b.applied].sort()).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
    expect(await ledger(first)).toEqual(["001_create_shops.sql", "002_add_city.sql"]);
  });

  it("treats Windows (CRLF) and Unix (LF) line endings as the same file", () => {
    expect(checksumOf("CREATE TABLE a ();\r\nSELECT 1;\r\n")).toBe(checksumOf("CREATE TABLE a ();\nSELECT 1;\n"));
  });
});

describe("test database guard", () => {
  it("only allows resetting a local database whose name ends in _test", () => {
    expect(() => assertSafeTestDb("postgres://test:test@127.0.0.1:54333/step09_test")).not.toThrow();
    expect(() => assertSafeTestDb("postgresql://u:p@ep-cool-name-123.us-east-2.aws.neon.tech/step09_test")).toThrow(/Refusing/);
    expect(() => assertSafeTestDb("postgres://test:test@127.0.0.1:54333/neondb")).toThrow(/Refusing/);
  });
});
