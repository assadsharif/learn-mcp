// open_order_form (step 09): what the order form widget offers to pick from.
//
// The caller's company's customers (name, email, city) and products (name,
// current list price), read inside the tenant transaction (forTenant), so
// row-level security applies AND each query filters by company itself
// (org_id = $1, checked by test/node/query-check.test.ts).
//
// The list price is shown only as an ESTIMATE in the form. create_order still
// never takes a price: the server charges the price at the moment of saving.
//
// Capped, so the result stays small for the model and the widget. A company
// with more than the cap is told so, and can still type a customer email the
// model gives, or ask the model to create the order in words.
import type { Client } from "pg";

export const MAX_FORM_CHOICES = 200;

export interface FormCustomer {
  name: string;
  email: string;
  city: string;
}

export interface FormProduct {
  name: string;
  list_price: number;
}

export interface OrderFormChoices {
  customers: FormCustomer[];
  products: FormProduct[];
  // True when there were more than MAX_FORM_CHOICES of either.
  truncated: boolean;
}

export async function orderFormChoices(db: Client, orgId: string, cap: number = MAX_FORM_CHOICES): Promise<OrderFormChoices> {
  // One row past the cap tells us whether there were more.
  const customers = await db.query<FormCustomer>(
    `SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY name, email LIMIT $2`,
    [orgId, cap + 1],
  );
  const products = await db.query<FormProduct>(
    `SELECT name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2`,
    [orgId, cap + 1],
  );
  return {
    customers: customers.rows.slice(0, cap),
    products: products.rows.slice(0, cap),
    truncated: customers.rows.length > cap || products.rows.length > cap,
  };
}
