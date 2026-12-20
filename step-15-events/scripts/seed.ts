// Copies the demo company's sample sales into another company, so a real
// signed-in account has data to ask about. Pure SQL, so it runs from the
// Node command (scripts/seed-my-company.ts) and from the tests alike.
//
// Idempotent: every insert skips a row that is already there (matched by
// its UNIQUE natural key: email, name or order number), so running it twice
// changes nothing. It runs in one transaction: all of it or none of it.
//
// Row-level security (migration 005) is forced on every table, so this
// script sets the company exactly as the Worker does (setTenant from
// src/tenant.ts). A transaction can only "be" one company at a time, so it
// works in two halves inside the SAME transaction:
//   1. as the SOURCE company: read its rows into memory (by natural keys)
//   2. as the TARGET company: insert them, looking IDs up by natural key
// The policy's WITH CHECK then refuses any row not for the target company,
// and no query ever sees both companies at once. (On Neon the owner role has
// BYPASSRLS and would see everything anyway; on the Docker test database the
// owner doesn't, which is how the tests prove the script really sets the
// company.)
import type { Client } from "pg";
import { setTenant } from "../src/tenant.ts";

export const DEMO_ORG = "demo-stockroom";

// Better Auth organization IDs are short random strings. Checking the shape
// stops a typo or a stray argument from creating rows under a junk company.
const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface SeedResult {
  customers: number;
  categories: number;
  products: number;
  orders: number;
  orderItems: number;
  sheetRows: number;
}

export async function seedCompany(db: Client, targetOrg: string, sourceOrg: string = DEMO_ORG): Promise<SeedResult> {
  if (!ORG_ID.test(targetOrg)) {
    throw new Error(`"${targetOrg}" doesn't look like a company ID (8 to 64 letters, digits, - or _).`);
  }
  if (targetOrg === sourceOrg) throw new Error("The target company must be different from the demo company.");

  await db.query("BEGIN");
  try {
    // --- 1. Read the source company's rows, by natural key. ---------------
    await setTenant(db, sourceOrg);
    const read = async (sql: string) => JSON.stringify((await db.query(sql, [sourceOrg])).rows);
    const customers = await read(`SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id`);
    const categories = await read(`SELECT name FROM categories WHERE org_id = $1 ORDER BY category_id`);
    const products = await read(
      `SELECT p.name, c.name AS category, p.list_price, p.description
       FROM products p JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
       WHERE p.org_id = $1 ORDER BY p.product_id`,
    );
    const orders = await read(
      `SELECT o.order_number, o.order_date::text AS order_date, c.email
       FROM orders o JOIN customers c ON (c.org_id, c.customer_id) = (o.org_id, o.customer_id)
       WHERE o.org_id = $1 ORDER BY o.order_id`,
    );
    const items = await read(
      `SELECT o.order_number, p.name AS product, i.quantity, i.unit_price
       FROM order_items i
       JOIN orders o ON (o.org_id, o.order_id) = (i.org_id, i.order_id)
       JOIN products p ON (p.org_id, p.product_id) = (i.org_id, i.product_id)
       WHERE i.org_id = $1 ORDER BY o.order_id, p.product_id`,
    );
    const sheet = await read(
      `SELECT order_number, order_date::text AS order_date, customer_name, customer_email, customer_city,
              product_name, category, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = $1 ORDER BY row_id`,
    );

    // --- 2. Insert them as the target company. ----------------------------
    // Dates were read as text (order_date::text), so no time zone can shift
    // them by a day on the way through JavaScript.
    // Each set of rows goes in as ONE json parameter ($2), unpacked by
    // jsonb_to_recordset, so no value is ever pasted into SQL text.
    await setTenant(db, targetOrg);
    const write = async (sql: string, rows: string) => (await db.query(sql, [targetOrg, rows])).rowCount ?? 0;
    const addedCustomers = await write(
      `INSERT INTO customers (org_id, name, email, city)
       SELECT $1, r.name, r.email, r.city FROM jsonb_to_recordset($2::jsonb) AS r(name text, email text, city text)
       ON CONFLICT (org_id, email) DO NOTHING`,
      customers,
    );
    const addedCategories = await write(
      `INSERT INTO categories (org_id, name)
       SELECT $1, r.name FROM jsonb_to_recordset($2::jsonb) AS r(name text)
       ON CONFLICT (org_id, name) DO NOTHING`,
      categories,
    );
    // IDs differ between companies, so rows are matched by their natural
    // keys (category name, customer email, product name, order number).
    const addedProducts = await write(
      `INSERT INTO products (org_id, category_id, name, list_price, description)
       SELECT $1, c.category_id, r.name, r.list_price, r.description
       FROM jsonb_to_recordset($2::jsonb) AS r(name text, category text, list_price numeric, description text)
       JOIN categories c ON (c.org_id, c.name) = ($1, r.category)
       ON CONFLICT (org_id, name) DO NOTHING`,
      products,
    );
    const addedOrders = await write(
      `INSERT INTO orders (org_id, order_number, order_date, customer_id)
       SELECT $1, r.order_number, r.order_date, c.customer_id
       FROM jsonb_to_recordset($2::jsonb) AS r(order_number text, order_date date, email text)
       JOIN customers c ON (c.org_id, c.email) = ($1, r.email)
       ON CONFLICT (org_id, order_number) DO NOTHING`,
      orders,
    );
    const addedItems = await write(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, r.quantity, r.unit_price
       FROM jsonb_to_recordset($2::jsonb) AS r(order_number text, product text, quantity int, unit_price numeric)
       JOIN orders o ON (o.org_id, o.order_number) = ($1, r.order_number)
       JOIN products p ON (p.org_id, p.name) = ($1, r.product)
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
      items,
    );
    // The flat sheet too, so compare_designs has the "before" to show. It has
    // no natural key, so it is copied only if the company has none of it yet.
    const addedSheet = await write(
      `INSERT INTO staging.flat_sales
         (org_id, order_number, order_date, customer_name, customer_email, customer_city,
          product_name, category, unit_price, quantity)
       SELECT $1, e.r->>'order_number', (e.r->>'order_date')::date, e.r->>'customer_name', e.r->>'customer_email',
              e.r->>'customer_city', e.r->>'product_name', e.r->>'category', e.r->>'unit_price', e.r->>'quantity'
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(r, n)
       WHERE NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)
       ORDER BY e.n`,
      sheet,
    );
    await db.query("COMMIT");
    return {
      customers: addedCustomers,
      categories: addedCategories,
      products: addedProducts,
      orders: addedOrders,
      orderItems: addedItems,
      sheetRows: addedSheet,
    };
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
