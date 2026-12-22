// What the orders table needs from a list_orders result, checked by hand.
//
// The widget never trusts the shape of what arrives: a host could replay an
// old result, or a later server version could change a field. Anything that
// doesn't match is dropped and reported as "unexpected", rather than drawing
// undefined in a cell. A few plain checks, so the widget shares no code with
// the server. Pure functions, tested in test/node/widget-orders.test.ts.

import { formatCount, formatRupees } from "./format.ts";

export interface Order {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
}

export interface OrdersPage {
  orders: Order[];
  nextCursor?: string;
}

const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function toOrder(v: unknown): Order | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!isString(o.order_number) || !isString(o.order_date) || !isString(o.customer) || !isString(o.city)) return null;
  if (!isNumber(o.lines) || !isNumber(o.units) || !isNumber(o.total)) return null;
  return {
    order_number: o.order_number,
    order_date: o.order_date,
    customer: o.customer,
    city: o.city,
    lines: o.lines,
    units: o.units,
    total: o.total,
  };
}

/** An order as one row of the shared Table, under ORDER_COLUMNS. */
export const ORDER_COLUMNS = [
  { label: "Order" },
  { label: "Date" },
  { label: "Customer" },
  { label: "City" },
  { label: "Lines", numeric: true },
  { label: "Units", numeric: true },
  { label: "Total", numeric: true },
];
export const orderRow = (o: Order): string[] => [
  o.order_number,
  o.order_date,
  o.customer,
  o.city,
  formatCount(o.lines),
  formatCount(o.units),
  formatRupees(o.total),
];

/** A list_orders structuredContent as an OrdersPage, or null if it isn't one. */
export function parseOrdersPage(value: unknown): OrdersPage | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.orders)) return null;
  const orders = v.orders.map(toOrder);
  if (orders.some((o) => o === null)) return null;
  const page: OrdersPage = { orders: orders as Order[] };
  if (isString(v.nextCursor) && v.nextCursor.length > 0) page.nextCursor = v.nextCursor;
  return page;
}

/**
 * The arguments for the next page: the SAME filters the model used, plus the
 * cursor. The cursor only marks a position, so changing a filter between
 * pages would give wrong rows; and the server refuses a cursor sealed for
 * another company or person anyway. Only list_orders' own filter names are
 * copied, never anything else that arrived as input.
 */
export function nextPageArguments(input: Record<string, unknown> | null, cursor: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const key of ["from", "to", "customer", "product", "limit"] as const) {
    const v = input?.[key];
    if (isString(v) || isNumber(v)) args[key] = v;
  }
  args.cursor = cursor;
  return args;
}

/** The first text block of a tool result: the server's own error message. */
export function textOf(result: { content?: { type: string; text?: string }[] }): string {
  const block = result.content?.find((c) => c.type === "text");
  return block?.text ?? "";
}
