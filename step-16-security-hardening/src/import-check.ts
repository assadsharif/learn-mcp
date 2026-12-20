// Checking one imported order's VALUES (step 12, instruction 5). The tool
// already checked the file's shape (src/imports.ts); this runs later, in the
// queue consumer. Whether the customer and products exist is checked by
// createOrder, inside the company.
//
// An order is saved whole or not at all, so one bad line fails the order. The
// bad line gets its own reason, and the other lines point to it.
//
// No Workers-only imports, so the tests run it in plain Node.
import { z } from "zod";
import type { ImportRow } from "./imports.ts";
import { MAX_ORDER_LINES, type NewOrder, ORDER_NUMBER_PATTERN } from "./orders.ts";

export const MAX_IMPORT_QUANTITY = 10_000;
const MAX_UNIT_PRICE = 99_999_999.99; // what numeric(10, 2) can hold

// Line number in the file -> why that line wasn't imported.
export type LineProblems = Map<number, string>;
export type CheckedOrder = { ok: true; order: NewOrder } | { ok: false; problems: LineProblems };

// The lines of one order, from a message that holds whole orders. A line with
// no order number stands alone, as in groupIntoOrders.
export function ordersIn(rows: ImportRow[]): ImportRow[][] {
  const groups = new Map<string, ImportRow[]>();
  for (const row of rows) {
    const key = row.order_number || `line ${row.row}`; // a space can't be in a valid number
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

// Gives every line without its own problem a pointer to the lines that have one.
export function explainAll(lines: ImportRow[], problems: LineProblems): LineProblems {
  const bad = [...problems.keys()].sort((a, b) => a - b).join(", ");
  return new Map(lines.map((l) => [l.row, problems.get(l.row) ?? `Not imported, because line ${bad} of the same order has a problem.`]));
}

// What is wrong with one line by itself, or null. It repeats a value only
// when the value passed a check, so odd text never travels into a reason.
function lineProblem(l: ImportRow, today: string): string | null {
  if (!l.order_number) return "order_number is missing.";
  if (!ORDER_NUMBER_PATTERN.test(l.order_number)) {
    return "order_number must be 1 to 30 letters, digits or hyphens, starting with a letter or digit.";
  }
  if (!z.iso.date().safeParse(l.order_date).success) return "order_date must be a real date written YYYY-MM-DD.";
  if (l.order_date < "2000-01-01" || l.order_date > today) return `order_date ${l.order_date} must be between 2000-01-01 and today (${today}).`;
  if (!z.email().safeParse(l.customer_email).success) return "customer_email must be an email address.";
  if (!l.product) return "product is missing.";
  if (/\p{Cc}/u.test(l.product)) return "product must be plain text on one line.";
  if (!/^\d{1,6}$/.test(l.quantity) || Number(l.quantity) < 1 || Number(l.quantity) > MAX_IMPORT_QUANTITY) {
    return `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY.toLocaleString("en-US")}.`;
  }
  if (l.unit_price !== undefined) {
    const price = /^\d{1,8}(\.\d{1,2})?$/.test(l.unit_price) ? Number(l.unit_price) : 0;
    if (price <= 0 || price > MAX_UNIT_PRICE) return "unit_price must be a positive amount in rupees with at most 2 decimals and no commas, for example 560.50.";
  }
  return null;
}

// `today` is YYYY-MM-DD.
export function checkOrder(lines: ImportRow[], today: string): CheckedOrder {
  const problems: LineProblems = new Map();
  const first = lines[0]!;
  const seen = new Set<string>();
  for (const l of lines) {
    const product = l.product.toLowerCase();
    const problem =
      lineProblem(l, today) ??
      // These compare with the order's first line.
      (l.order_date !== first.order_date ? `order_date differs from line ${first.row} of the same order.` : null) ??
      (l.customer_email.toLowerCase() !== first.customer_email.toLowerCase() ? `customer_email differs from line ${first.row} of the same order.` : null) ??
      // Refused, not added together: two lines may carry two prices, and
      // guessing which one is right would change the company's records.
      (seen.has(product) ? "This product is already on another line of the same order. Put the total quantity on one line." : null);
    seen.add(product);
    if (problem) problems.set(l.row, problem);
  }
  if (lines.length > MAX_ORDER_LINES) problems.set(first.row, `An order can hold at most ${MAX_ORDER_LINES} lines.`);
  if (problems.size > 0) return { ok: false, problems: explainAll(lines, problems) };
  return {
    ok: true,
    order: {
      orderNumber: first.order_number,
      orderDate: first.order_date,
      customerEmail: first.customer_email,
      items: lines.map((l) => ({ product: l.product, quantity: Number(l.quantity), ...(l.unit_price !== undefined ? { unitPrice: l.unit_price } : {}) })),
    },
  };
}
