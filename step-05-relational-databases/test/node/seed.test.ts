// The seed script, against a fresh Docker database with every migration.
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../../scripts/migrator.ts";
import { seedCompany } from "../../scripts/seed.ts";
import { TEST_ADMIN_URL, assertSafeTestDb } from "../test-db.ts";

const NAME = `step05_seed_${process.pid}_test`;
const URL_ = TEST_ADMIN_URL.replace(/\/postgres$/, `/${NAME}`);
let db: Client;

beforeAll(async () => {
  assertSafeTestDb(URL_);
  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();
  db = new Client({ connectionString: URL_ });
  await db.connect();
  await migrate(db, "db/migrations");
});

afterAll(async () => {
  await db.end();
});

const count = async (table: string, org: string) =>
  Number((await db.query(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [org])).rows[0].n);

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

  it("keeps the price paid on each line", async () => {
    const { rows } = await db.query(
      `SELECT oi.unit_price::text AS price, count(*)::int AS n
       FROM order_items oi JOIN products p USING (org_id, product_id)
       WHERE oi.org_id = $1 AND p.name = 'Cooking Oil 1L' GROUP BY 1 ORDER BY 1`,
      ["org_asad_12345"],
    );
    expect(rows).toEqual([{ price: "560.00", n: 7 }, { price: "610.00", n: 7 }]);
  });

  it("refuses the demo company itself, and an ID that isn't one", async () => {
    await expect(seedCompany(db, "demo-stockroom")).rejects.toThrow(/different from the demo/);
    await expect(seedCompany(db, "x'; DROP TABLE orders; --")).rejects.toThrow(/doesn't look like a company ID/);
  });
});
