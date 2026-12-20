// create_order: the one tool that writes. It runs inside forTenant, so the
// whole thing is ONE transaction with the company set: the order and every
// one of its lines go in together, or (on any error) nothing does.
//
// What the model supplies, and what it can't:
//   - the order number, the customer's email, and product NAMES with
//     quantities. Never an ID: customers and products are looked up by their
//     natural keys inside the caller's company (org_id = $1, and row-level
//     security besides), so another company's customer or product simply
//     isn't found.
//   - never a price (only a bulk import may give one: see unitPrice).
//     Each line's unit_price is copied from the product's
//     list_price at this moment, in SQL, as designed in step 5: the line
//     keeps the price actually charged even if the list price changes later.
//
// Every "no" comes back as a CreateOrderRefusal with a message the model can
// act on, and nothing written. The messages only repeat what the caller
// typed, so a customer or product of another company gets exactly the same
// reply as one that exists nowhere (book lesson 19.10).
import type { Client } from "pg";
import { type EventCause, recordOrderEvents } from "./events";

// Shared by create_order and submit_draft (step 11), so both accept exactly
// the same order numbers and order sizes.
export const ORDER_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,29}$/;
export const MAX_ORDER_LINES = 20;

export interface NewOrder {
  orderNumber: string;
  orderDate?: string; // 'YYYY-MM-DD'; today (the database's date) when left out
  customerEmail: string;
  // unitPrice is only ever set by a bulk import (step 12): an old order keeps
  // the price it was sold at. create_order and submit_draft never pass it.
  items: { product: string; quantity: number; unitPrice?: string }[];
}

export interface CreatedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  units: number;
  total: number;
}

export type CreateOrderResult =
  | { ok: true; order: CreatedOrder }
  | { ok: false; reason: "customer" | "duplicate"; message: string }
  // `missing`: the product names, as given, that this company doesn't have.
  | { ok: false; reason: "products"; missing: string[]; message: string };

// `cause` (step 15): who placed the order, in which request. When given, the
// order's events (order.created, and sales.threshold_reached if this order
// passed the monthly target) are written to the outbox IN THIS SAME
// TRANSACTION (src/events.ts), so they exist exactly when the order does.
// create_order and submit_draft pass it; a bulk import of past orders
// doesn't, so it announces nothing.
export async function createOrder(db: Client, orgId: string, input: NewOrder, cause?: EventCause): Promise<CreateOrderResult> {
  // 1. The customer, by email, in this company only.
  const customer = (
    await db.query<{ customer_id: number; name: string; city: string }>(
      `SELECT customer_id, name, city FROM customers WHERE org_id = $1 AND lower(email) = lower($2)`,
      [orgId, input.customerEmail],
    )
  ).rows[0];
  if (!customer) {
    return {
      ok: false,
      reason: "customer",
      message: `No customer with the email ${input.customerEmail}. Nothing was created. Check the email with the user (list_orders with a customer filter shows existing customers' orders), or add the customer first.`,
    };
  }

  // 2. Every product, by name (any case), in this company only.
  const names = input.items.map((i) => i.product);
  const found = (
    await db.query<{ product_id: number; name: string; key: string }>(
      `SELECT product_id, name, lower(name) AS key FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
      [orgId, names.map((n) => n.toLowerCase())],
    )
  ).rows;
  const missing = names.filter((n) => !found.some((p) => p.key === n.toLowerCase()));
  if (missing.length > 0) {
    return {
      ok: false,
      reason: "products",
      missing,
      message: `No product named ${missing.map((n) => `"${n}"`).join(", ")}. Nothing was created. Use the exact product name (get_sales_summary by product lists them) and try again.`,
    };
  }

  // 3. The order. ON CONFLICT DO NOTHING: an order number already used in
  // this company inserts nothing and returns no row, instead of an error
  // that would abort the transaction. (Another company's numbers don't
  // matter: the key is (org_id, order_number).) This also makes a retry of
  // the same call safe: it can't create the order twice.
  const order = (
    await db.query<{ order_id: number; order_date: string }>(
      `INSERT INTO orders (org_id, order_number, order_date, customer_id)
       VALUES ($1, $2, coalesce($3::date, current_date), $4)
       ON CONFLICT (org_id, order_number) DO NOTHING
       RETURNING order_id, to_char(order_date, 'YYYY-MM-DD') AS order_date`,
      [orgId, input.orderNumber, input.orderDate ?? null, customer.customer_id],
    )
  ).rows[0];
  if (!order) {
    return {
      ok: false,
      reason: "duplicate",
      message: `Order ${input.orderNumber} already exists, so nothing was created. If this was a retry, the first attempt worked: check it with list_orders. Otherwise choose another order number.`,
    };
  }

  // 4. The lines, with today's list price copied into unit_price, unless an
  // import gave the price the line was sold at.
  const lines = (
    await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, p.product_id, i.quantity, coalesce(i.unit_price, p.list_price)
       FROM jsonb_to_recordset($3::jsonb) AS i(product_id int, quantity int, unit_price numeric)
       JOIN products p ON (p.org_id, p.product_id) = ($1, i.product_id)
       RETURNING (SELECT name FROM products WHERE (org_id, product_id) = ($1, order_items.product_id)) AS product,
                 quantity, unit_price::float8 AS unit_price, (quantity * unit_price)::float8 AS line_total`,
      [
        orgId,
        order.order_id,
        JSON.stringify(input.items.map((i) => ({ product_id: found.find((p) => p.key === i.product.toLowerCase())!.product_id, quantity: i.quantity, unit_price: i.unitPrice }))),
      ],
    )
  ).rows;

  const total = Math.round(lines.reduce((t, l) => t + l.line_total, 0) * 100) / 100;
  const units = lines.reduce((t, l) => t + l.quantity, 0);
  if (cause) {
    await recordOrderEvents(db, orgId, cause, {
      orderId: order.order_id,
      orderNumber: input.orderNumber,
      orderDate: order.order_date,
      total,
      units,
      customerName: customer.name,
    });
  }
  return {
    ok: true,
    order: {
      order_number: input.orderNumber,
      order_date: order.order_date,
      customer: customer.name,
      city: customer.city,
      lines,
      units,
      total,
    },
  };
}

// An order that already exists, as create_order would have returned it, plus
// its customer's email. submit_draft uses it when a retry meets "duplicate",
// to tell "my own earlier attempt was saved" apart from "another order already
// uses this number". Company-scoped in the WHERE and in every join.
export async function readSavedOrder(
  db: Client,
  orgId: string,
  orderNumber: string,
): Promise<{ customerEmail: string; order: CreatedOrder } | null> {
  const rows = (
    await db.query<{ email: string; customer: string; city: string; order_date: string; product: string; quantity: number; unit_price: number; line_total: number }>(
      `SELECT c.email, c.name AS customer, c.city, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
              p.name AS product, oi.quantity, oi.unit_price::float8 AS unit_price, (oi.quantity * oi.unit_price)::float8 AS line_total
       FROM orders o
       JOIN customers c ON (c.org_id, c.customer_id) = (o.org_id, o.customer_id)
       JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
       JOIN products p ON (p.org_id, p.product_id) = (oi.org_id, oi.product_id)
       WHERE o.org_id = $1 AND o.order_number = $2
       ORDER BY lower(p.name)`,
      [orgId, orderNumber],
    )
  ).rows;
  const first = rows[0];
  if (!first) return null;
  const lines = rows.map(({ product, quantity, unit_price, line_total }) => ({ product, quantity, unit_price, line_total }));
  return {
    customerEmail: first.email,
    order: {
      order_number: orderNumber,
      order_date: first.order_date,
      customer: first.customer,
      city: first.city,
      lines,
      units: lines.reduce((t, l) => t + l.quantity, 0),
      total: Math.round(lines.reduce((t, l) => t + l.line_total, 0) * 100) / 100,
    },
  };
}

// Does a saved order hold exactly this customer and these products and
// quantities? Names and emails compare in any case, as createOrder looks
// them up.
export function sameContents(saved: { customerEmail: string; order: CreatedOrder }, customerEmail: string, items: { product: string; quantity: number }[]): boolean {
  const norm = (list: { product: string; quantity: number }[]) =>
    JSON.stringify(list.map((i) => [i.product.toLowerCase(), i.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  return saved.customerEmail.toLowerCase() === customerEmail.toLowerCase() && norm(saved.order.lines) === norm(items);
}
