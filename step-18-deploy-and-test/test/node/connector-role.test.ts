// The connector role stockroom_app (migration 004), on the Docker test
// database that global setup built with every migration.
//
// Two kinds of proof:
//   1. The catalog: its attributes, memberships and every privilege it holds
//      are EXACTLY what migration 004 grants (scripts/role-report.ts, the same
//      check `npm run db:check-role` runs against a Neon branch).
//   2. Behaviour: logged in AS stockroom_app, the things it must not do are
//      really refused by Postgres, and the things it needs really work.
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXPECTED_COLUMN_PRIVILEGES, EXPECTED_TABLE_PRIVILEGES, connectorProblems, roleReport, type RoleReport } from "../../scripts/role-report.ts";
import { setTenant } from "../../src/tenant.ts";
import { TEST_APP_URL, TEST_BYPASS_URL, TEST_DB_URL } from "../test-db.ts";

let owner: Client;
let app: Client;
// The test superuser: only to plant role attributes an owner may not set
// (BYPASSRLS), and to look rows up across companies.
let superuser: Client;
let report: RoleReport;

beforeAll(async () => {
  owner = new Client({ connectionString: TEST_DB_URL });
  app = new Client({ connectionString: TEST_APP_URL });
  superuser = new Client({ connectionString: TEST_BYPASS_URL });
  await owner.connect();
  await app.connect();
  await superuser.connect();
  report = await roleReport(owner);
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await superuser?.end();
});

// Runs `sql` as stockroom_app inside a transaction that is always rolled
// back, so a test that wrongly succeeds still leaves no trace. With a
// company, it is set first, as forTenant does.
async function asApp(sql: string, params: unknown[] = [], company?: string): Promise<void> {
  await app.query("BEGIN");
  try {
    if (company) await setTenant(app, company);
    await app.query(sql, params);
  } finally {
    await app.query("ROLLBACK");
  }
}

describe("stockroom_app in the catalog", () => {
  it("has no attribute that skips checks: NOBYPASSRLS, not superuser, no CREATEROLE/CREATEDB/REPLICATION, NOINHERIT", () => {
    expect(report.connector).toMatchObject({
      bypassrls: false,
      superuser: false,
      createrole: false,
      createdb: false,
      replication: false,
      inherit: false,
      login: true,
    });
  });

  it("is a member of no role, so it can't borrow anyone's privileges", () => {
    expect(report.memberOf).toEqual([]);
  });

  it("holds exactly SELECT on the business tables and staging.flat_sales, and INSERT on orders and order_items", () => {
    expect(report.tablePrivileges).toEqual(EXPECTED_TABLE_PRIVILEGES);
  });

  it("may UPDATE only published_at on event_outbox, so an event's content can't be changed (015)", () => {
    expect(report.columnPrivileges).toEqual(EXPECTED_COLUMN_PRIVILEGES);
  });

  it("can't create objects in any schema and owns nothing", () => {
    expect(report.createInSchemas).toEqual([]);
    expect(report.ownsObjects).toEqual([]);
  });

  it("may connect to the database but not CREATE schemas in it", () => {
    expect(report.databasePrivileges).toContain("CONNECT");
    expect(report.databasePrivileges).not.toContain("CREATE");
  });

  it("passes the same check npm run db:check-role runs on Neon (role, row-level security and the 19.10 gaps)", () => {
    expect(connectorProblems(report)).toEqual([]);
  });

  it("the check itself notices a privilege that shouldn't be there", () => {
    // A planted finding, so we know the check can fail (a check that can't
    // fail proves nothing).
    const planted = { ...report, tablePrivileges: [...report.tablePrivileges, "public.orders: DELETE"] };
    expect(connectorProblems(planted)).toContain("unexpected privileges: public.orders: DELETE");
    const bypass = { ...report, connector: { ...report.connector!, bypassrls: true } };
    expect(connectorProblems(bypass)).toContain("stockroom_app has BYPASSRLS");
  });

  it("reports EFFECTIVE privileges: a grant to PUBLIC, not to stockroom_app by name, is still found", async () => {
    // Planted for real in the database, inside a transaction that is rolled
    // back, so nothing is left behind and no other test can see it.
    await owner.query("BEGIN");
    try {
      await owner.query("CREATE TABLE public.public_probe (id int)");
      await owner.query("GRANT SELECT ON public.public_probe TO PUBLIC");
      await owner.query("GRANT CREATE ON SCHEMA staging TO PUBLIC");
      const planted = await roleReport(owner);
      expect(planted.tablePrivileges).toContain("public.public_probe: SELECT");
      expect(planted.createInSchemas).toContain("staging");
      expect(connectorProblems(planted)).toEqual([
        "unexpected privileges: public.public_probe: SELECT",
        "can CREATE in schema(s): staging",
      ]);
    } finally {
      await owner.query("ROLLBACK");
    }
  });
});

describe("migration 004 refuses an existing stockroom_app that isn't safe", () => {
  // Each case changes the real role inside a transaction, re-runs the whole
  // migration file in that transaction, and rolls back. Role changes in
  // Postgres are transactional, so the role is untouched afterwards.
  // Read from the step folder, where npm test runs (like global setup does).
  const MIGRATION = readFileSync("db/migrations/004_connector_role.sql", "utf8");

  // As the superuser: only a role with BYPASSRLS may give BYPASSRLS.
  async function migrateAfter(setup: string[]): Promise<void> {
    await superuser.query("BEGIN");
    try {
      for (const sql of setup) await superuser.query(sql);
      await superuser.query(MIGRATION);
    } finally {
      await superuser.query("ROLLBACK");
    }
  }

  it("re-runs cleanly when the existing role is already safe", async () => {
    await expect(migrateAfter([])).resolves.toBeUndefined();
  });

  it.each([
    ["it can't log in (NOLOGIN)", ["ALTER ROLE stockroom_app NOLOGIN"], /cannot log in/],
    ["it has BYPASSRLS", ["ALTER ROLE stockroom_app BYPASSRLS"], /privileged attribute/],
    ["it has INHERIT", ["ALTER ROLE stockroom_app INHERIT"], /privileged attribute/],
    [
      "it is a member of another role (SET ROLE would work even with NOINHERIT)",
      ["CREATE ROLE probe_group NOLOGIN", "GRANT probe_group TO stockroom_app"],
      /member of: probe_group/,
    ],
  ])("stops when %s", async (_name, setup, message) => {
    await expect(migrateAfter(setup)).rejects.toThrow(message);
  });
});

describe("stockroom_app in action", () => {
  it("logs in as itself", async () => {
    const { rows } = await app.query<{ me: string }>("SELECT current_user AS me");
    expect(rows[0]?.me).toBe("stockroom_app");
  });

  it("can read the business tables and the flat sheet", async () => {
    for (const table of ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]) {
      await expect(asApp(`SELECT count(*) FROM ${table}`)).resolves.toBeUndefined();
    }
  });

  it("can insert an order and its line (the only writes create_order needs)", async () => {
    // Uses an existing demo customer and product; rolled back afterwards.
    const { rows } = await superuser.query<{ org_id: string; customer_id: number; product_id: number }>(
      `SELECT c.org_id, c.customer_id, p.product_id FROM customers c JOIN products p USING (org_id) LIMIT 1`,
    );
    const r = rows[0]!;
    await expect(
      asApp(
        `WITH o AS (INSERT INTO orders (org_id, order_number, order_date, customer_id)
                    VALUES ($1, 'TEST-ROLE-1', current_date, $2) RETURNING org_id, order_id)
         INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT o.org_id, o.order_id, $3, 1, 1.00 FROM o`,
        [r.org_id, r.customer_id, r.product_id],
        r.org_id,
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["UPDATE", "UPDATE orders SET order_date = order_date"],
    ["DELETE", "DELETE FROM order_items"],
    ["TRUNCATE", "TRUNCATE order_items"],
    ["INSERT into customers", "INSERT INTO customers (org_id, name, email, city) VALUES ('x', 'x', 'x@x.test', 'x')"],
    ["reading the staging 1NF lines", "SELECT * FROM staging.sales_lines_1nf"],
    ["reading the migration ledger", "SELECT * FROM schema_migrations"],
  ])("is refused: %s", async (_name, sql) => {
    await expect(asApp(sql)).rejects.toThrow(/permission denied/);
  });

  it.each([
    ["CREATE TABLE in public", "CREATE TABLE public.sneaky (id int)"],
    ["CREATE TABLE in staging", "CREATE TABLE staging.sneaky (id int)"],
    ["CREATE SCHEMA", "CREATE SCHEMA sneaky"],
    ["ALTER TABLE", "ALTER TABLE orders ADD COLUMN sneaky int"],
    ["DROP TABLE", "DROP TABLE order_items"],
    ["ALTER TABLE ... DISABLE ROW LEVEL SECURITY", "ALTER TABLE orders DISABLE ROW LEVEL SECURITY"],
    ["CREATE ROLE", "CREATE ROLE sneaky"],
  ])("can't change the schema: %s", async (_name, sql) => {
    await expect(asApp(sql)).rejects.toThrow(/permission denied|must be owner/);
  });
});
