// Queries with their WHERE clause left out: PostgreSQL's row-level security, not
// the query text, must still keep B's rows from A. Every query runs as
// stockroom_app, the Worker's own role, through the forTenant the tools use.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_TABLES } from "../../scripts/role-report.ts";
import { forTenant } from "../../src/db";
import { callApproved, callTool, ok } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("rls");
  // So that every table has rows of both companies.
  for (const p of [c.aManager, c.bManager]) {
    await ok(callApproved(p, "update_company_settings", { currency: "PKR" }));
    await ok(callTool(p.accessToken, "start_csv_import", { kind: "stock_count", csv: "sku,counted\nOIL-1L,1" }));
  }
});

// A tool's context for this company, as protectMcp builds it.
const ctxFor = (orgId: string): { http: { authInfo: AuthInfo } } => ({
  http: {
    authInfo: {
      token: "t",
      clientId: "c",
      scopes: [],
      extra: { tenant: { userId: "user-rls", orgId, role: "staff", tier: "shared", requestId: crypto.randomUUID() }, route: { tier: "shared", binding: "HYPERDRIVE" } },
    },
  },
});
const companiesIn = (orgId: string, table: string) =>
  forTenant(ctxFor(orgId), async (db) => [...new Set((await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`)).rows.map((r) => r.org_id))]);

describe("reading with no WHERE clause", () => {
  // Nobody has a finished import line here, so that one table is empty.
  it.each(TENANT_TABLES.filter((t) => t !== "public.csv_import_rows"))("%s: each company sees its own rows, and only those", async (table) => {
    expect(await companiesIn(c.aManager.orgId, table)).toEqual([c.aManager.orgId]);
    expect(await companiesIn(c.bManager.orgId, table)).toEqual([c.bManager.orgId]);
  });

  it("with no company set at all, stockroom_app sees nothing", async () => {
    const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    db.on("error", () => {}); // the Workers runtime reports the closing socket as one
    await db.connect();
    try {
      for (const table of TENANT_TABLES) expect((await db.query(`SELECT 1 FROM ${table}`)).rows, table).toEqual([]);
    } finally {
      await db.end();
    }
  });
});

describe("writing from inside A's transaction", () => {
  const asA = (sql: string, params: unknown[] = []) => forTenant(ctxFor(c.aManager.orgId), (db) => db.query(sql, params));

  it("can't insert a row labelled as B's", async () => {
    await expect(asA("INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_quantity) VALUES ($1, 'SNEAK', 'x', 'x', 1, 1)", [c.bManager.orgId])).rejects.toThrow(/row-level security/);
  });

  it("can't point a row of A's at a product of B's", async () => {
    const bProduct = await forTenant(ctxFor(c.bManager.orgId), async (db) => (await db.query<{ product_id: string }>("SELECT product_id FROM products LIMIT 1")).rows[0]!.product_id);
    await expect(asA("INSERT INTO stock_movements (org_id, product_id, quantity, reason, user_id) VALUES ($1, $2, 1, 'returned', 'x')", [c.aManager.orgId, bProduct])).rejects.toThrow(/foreign key/);
  });

  it("an UPDATE with no WHERE clause changes only A's rows", async () => {
    const changed = await asA("UPDATE products SET reorder_point = 9 RETURNING org_id");
    expect([...new Set(changed.rows.map((r) => r.org_id))]).toEqual([c.aManager.orgId]);
    const b = await forTenant(ctxFor(c.bManager.orgId), async (db) => (await db.query("SELECT 1 FROM products WHERE reorder_point = 9")).rowCount);
    expect(b).toBe(0);
  });

  it.each(["DELETE FROM stock_movements", "UPDATE stock_movements SET quantity = 1", "UPDATE audit_events SET outcome = 'ok'", "UPDATE purchase_orders SET created_by = 'x'", "TRUNCATE products", "UPDATE tenants SET tier = 'shared'"])(
    "history and routing can't be rewritten: %s",
    async (sql) => {
      await expect(asA(sql)).rejects.toThrow(/permission denied/);
    },
  );
});
