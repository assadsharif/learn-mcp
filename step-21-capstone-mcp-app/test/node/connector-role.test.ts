// stockroom_app, the role the Worker logs in as, holds exactly the rights the
// migrations give it and nothing more, and row-level security is on for every
// company table. `npm run db:check-role` runs the same check on Neon.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { EXPECTED_COLUMN_PRIVILEGES, EXPECTED_TABLE_PRIVILEGES, connectorProblems, roleReport } from "../../scripts/role-report.ts";
import { ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = "step21_role_test";
let owner: Client;
beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
});
afterAll(() => owner?.end());

describe("the connector role", () => {
  it("has exactly the expected rights, and no problem is found", async () => {
    const report = await roleReport(owner);
    expect(connectorProblems(report)).toEqual([]);
    expect(report.tablePrivileges).toEqual([...EXPECTED_TABLE_PRIVILEGES].sort());
    expect(report.columnPrivileges).toEqual([...EXPECTED_COLUMN_PRIVILEGES].sort());
  });

  // Each mistake is made in a transaction, must be found, and is undone.
  it.each([
    ["GRANT DELETE ON stock_movements TO stockroom_app", "public.stock_movements: DELETE"],
    ["GRANT SELECT ON schema_migrations TO PUBLIC", "public.schema_migrations: SELECT"],
    ["GRANT UPDATE (quantity) ON stock_movements TO stockroom_app", "stock_movements.quantity"],
    ["ALTER TABLE suppliers NO FORCE ROW LEVEL SECURITY", "public.suppliers: row-level security is not forced"],
    ["ALTER TABLE suppliers DISABLE ROW LEVEL SECURITY", "public.suppliers: row-level security is not enabled"],
    ["CREATE POLICY everyone ON products FOR SELECT TO PUBLIC USING (true)", "public.products policy everyone"],
    ["CREATE TABLE extra (org_id text)", "public.extra: row-level security is not enabled"],
    ["CREATE FUNCTION peek() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT 1::bigint'", "SECURITY DEFINER"],
  ])("finds: %s", async (sql, problem) => {
    await owner.query("BEGIN");
    try {
      await owner.query(sql);
      expect(connectorProblems(await roleReport(owner)).join("\n")).toContain(problem);
    } finally {
      await owner.query("ROLLBACK");
    }
  });
});
