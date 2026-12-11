// The seed script, against a fresh Docker database with every migration,
// run AS THE OWNER, which row-level security holds (no BYPASSRLS). So these
// tests also prove the seed sets the company itself: if it didn't, it would
// read no demo rows and write none.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step08_seed_${process.pid}_test`;
let db: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  db = await connect(ownerUrl(NAME));
});

afterAll(async () => {
  await db?.end();
});

// Counted as that company: the only way the owner can see its rows.
const count = (table: string, org: string) =>
  inTenantTransaction(db, org, async () =>
    Number((await db.query(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [org])).rows[0].n),
  );

describe("seedCompany", () => {
  it("copies every demo row into the company", async () => {
    const added = await seedCompany(db, "org_asad_12345");
    expect(added).toEqual({ customers: 7, categories: 7, products: 10, orders: 125, orderItems: 249, sheetRows: 245 });
    for (const table of ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]) {
      expect(await count(table, "org_asad_12345"), table).toBe(await count(table, "demo-stockroom"));
    }
  });

  it("changes nothing when run a second time", async () => {
    const again = await seedCompany(db, "org_asad_12345");
    expect(again).toEqual({ customers: 0, categories: 0, products: 0, orders: 0, orderItems: 0, sheetRows: 0 });
    expect(await count("order_items", "org_asad_12345")).toBe(249);
  });

  it("keeps the price paid on each line, and the order dates exactly", async () => {
    const rows = await inTenantTransaction(db, "org_asad_12345", async () =>
      (
        await db.query(
          `SELECT oi.unit_price::text AS price, count(*)::int AS n
           FROM order_items oi JOIN products p USING (org_id, product_id)
           WHERE oi.org_id = $1 AND p.name = 'Cooking Oil 1L' GROUP BY 1 ORDER BY 1`,
          ["org_asad_12345"],
        )
      ).rows,
    );
    expect(rows).toEqual([{ price: "560.00", n: 7 }, { price: "610.00", n: 7 }]);
    // Dates pass through JavaScript as text, so no time zone shifts them.
    const dates = async (org: string) =>
      inTenantTransaction(db, org, async () =>
        (await db.query(`SELECT string_agg(order_number || '=' || order_date, ',' ORDER BY order_number) AS d FROM orders WHERE org_id = $1`, [org]))
          .rows[0].d,
      );
    expect(await dates("org_asad_12345")).toBe(await dates("demo-stockroom"));
  });

  it("leaves nothing visible to the owner when no company is set", async () => {
    expect(Number((await db.query("SELECT count(*) AS n FROM orders")).rows[0].n)).toBe(0);
  });

  it("refuses the demo company itself, and an ID that isn't one", async () => {
    await expect(seedCompany(db, "demo-stockroom")).rejects.toThrow(/different from the demo/);
    await expect(seedCompany(db, "x'; DROP TABLE orders; --")).rejects.toThrow(/doesn't look like a company ID/);
  });
});
