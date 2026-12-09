// Copies the demo company's sample sales into another company, so a real
// signed-in account has data to ask about. Pure SQL, so it runs from the
// Node command (scripts/seed-my-company.ts) and from the tests alike.
//
// Idempotent: every insert skips a row that is already there (matched by
// its UNIQUE natural key: email, name or order number), so running it twice
// changes nothing. It runs in one transaction: all of it or none of it.
import type { Client } from "pg";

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
    const params = [sourceOrg, targetOrg];
    const customers = await db.query(
      `INSERT INTO customers (org_id, name, email, city)
       SELECT $2, name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id
       ON CONFLICT (org_id, email) DO NOTHING`,
      params,
    );
    const categories = await db.query(
      `INSERT INTO categories (org_id, name)
       SELECT $2, name FROM categories WHERE org_id = $1 ORDER BY category_id
       ON CONFLICT (org_id, name) DO NOTHING`,
      params,
    );
    // IDs differ between companies, so rows are matched by their natural
    // keys (category name, customer email, product name, order number).
    const products = await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $2, tc.category_id, p.name, p.list_price
       FROM products p
       JOIN categories sc ON (sc.org_id, sc.category_id) = (p.org_id, p.category_id)
       JOIN categories tc ON (tc.org_id, tc.name) = ($2, sc.name)
       WHERE p.org_id = $1 ORDER BY p.product_id
       ON CONFLICT (org_id, name) DO NOTHING`,
      params,
    );
    const orders = await db.query(
      `INSERT INTO orders (org_id, order_number, order_date, customer_id)
       SELECT $2, o.order_number, o.order_date, tc.customer_id
       FROM orders o
       JOIN customers sc ON (sc.org_id, sc.customer_id) = (o.org_id, o.customer_id)
       JOIN customers tc ON (tc.org_id, tc.email) = ($2, sc.email)
       WHERE o.org_id = $1 ORDER BY o.order_id
       ON CONFLICT (org_id, order_number) DO NOTHING`,
      params,
    );
    const orderItems = await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $2, tor.order_id, tp.product_id, i.quantity, i.unit_price
       FROM order_items i
       JOIN orders sor ON (sor.org_id, sor.order_id) = (i.org_id, i.order_id)
       JOIN products sp ON (sp.org_id, sp.product_id) = (i.org_id, i.product_id)
       JOIN orders tor ON (tor.org_id, tor.order_number) = ($2, sor.order_number)
       JOIN products tp ON (tp.org_id, tp.name) = ($2, sp.name)
       WHERE i.org_id = $1
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
      params,
    );
    // The flat sheet too, so compare_designs has the "before" to show. It has
    // no natural key, so it is copied only if the company has none of it yet.
    const sheet = await db.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_number, order_date, customer_name, customer_email, customer_city,
          product_name, category, unit_price, quantity)
       SELECT $2, order_number, order_date, customer_name, customer_email, customer_city,
              product_name, category, unit_price, quantity
       FROM staging.flat_sales
       WHERE org_id = $1 AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $2)
       ORDER BY row_id`,
      params,
    );
    await db.query("COMMIT");
    return {
      customers: customers.rowCount ?? 0,
      categories: categories.rowCount ?? 0,
      products: products.rowCount ?? 0,
      orders: orders.rowCount ?? 0,
      orderItems: orderItems.rowCount ?? 0,
      sheetRows: sheet.rowCount ?? 0,
    };
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
