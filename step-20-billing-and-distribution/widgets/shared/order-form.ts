// The order form's rules, kept out of React so they are easy to test
// (test/node/widget-order-form.test.ts): read open_order_form's choices,
// check what the user typed, estimate the total, and build create_order's
// arguments.
//
// The arguments use EXACTLY create_order's input fields: order_number,
// order_date, customer_email, items [{ product, quantity }]. Never a price
// (the server charges the current list price) and never a company or user
// (the server takes those from the signed-in user's token).

export interface Customer {
  name: string;
  email: string;
  city: string;
}

export interface Product {
  name: string;
  list_price: number;
}

export interface FormChoices {
  customers: Customer[];
  products: Product[];
  truncated: boolean;
}

export interface Line {
  product: string;
  quantity: number;
}

export interface Draft {
  orderNumber: string;
  orderDate: string; // "" for today
  customerEmail: string;
  lines: Line[];
}

export const MAX_LINES = 20; // create_order's own limit
export const MAX_QUANTITY = 1000;
// create_order's own order number rule (src/index.ts).
const ORDER_NUMBER = /^[A-Za-z0-9][A-Za-z0-9-]{0,29}$/;

const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** open_order_form's structuredContent as FormChoices, or null if it isn't. */
export function parseFormChoices(value: unknown): FormChoices | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.customers) || !Array.isArray(v.products)) return null;
  const customers: Customer[] = [];
  for (const c of v.customers) {
    const r = c as Record<string, unknown> | null;
    if (!r || !isString(r.name) || !isString(r.email) || !isString(r.city)) return null;
    customers.push({ name: r.name, email: r.email, city: r.city });
  }
  const products: Product[] = [];
  for (const p of v.products) {
    const r = p as Record<string, unknown> | null;
    if (!r || !isString(r.name) || !isNumber(r.list_price)) return null;
    products.push({ name: r.name, list_price: r.list_price });
  }
  return { customers, products, truncated: v.truncated === true };
}

/** What is wrong with the draft, in words for the user; empty when it can be reviewed. */
export function problemsWith(draft: Draft, choices: FormChoices, today: string): string[] {
  const problems: string[] = [];
  const number = draft.orderNumber.trim();
  if (!number) problems.push("Enter an order number, for example SO-2101.");
  else if (!ORDER_NUMBER.test(number)) problems.push("The order number may use only letters, digits and hyphens (up to 30), starting with a letter or digit.");
  if (draft.orderDate && (draft.orderDate > today || draft.orderDate < "2000-01-01")) problems.push(`The order date must be between 2000-01-01 and today (${today}).`);
  if (!choices.customers.some((c) => c.email === draft.customerEmail)) problems.push("Choose a customer.");
  const filled = draft.lines.filter((l) => l.product);
  if (filled.length === 0) problems.push("Add at least one product.");
  if (filled.length > MAX_LINES) problems.push(`An order can hold at most ${MAX_LINES} products.`);
  const names = filled.map((l) => l.product.toLowerCase());
  if (new Set(names).size !== names.length) problems.push("Each product may appear once; add the quantities together.");
  if (filled.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QUANTITY)) {
    problems.push(`Each quantity must be a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  return problems;
}

/**
 * The estimated total at today's list prices. Only an estimate: the server
 * charges the price at the moment it saves the order, and the success screen
 * shows the server's own total.
 */
export function estimateTotal(lines: Line[], products: Product[]): number {
  const price = new Map(products.map((p) => [p.name, p.list_price]));
  const cents = lines.reduce((sum, l) => sum + Math.round((price.get(l.product) ?? 0) * 100) * l.quantity, 0);
  return cents / 100;
}

/** create_order's arguments, and nothing else. */
export function createOrderArguments(draft: Draft): {
  order_number: string;
  order_date?: string;
  customer_email: string;
  items: Line[];
} {
  const items = draft.lines.filter((l) => l.product).map((l) => ({ product: l.product, quantity: l.quantity }));
  return {
    order_number: draft.orderNumber.trim(),
    ...(draft.orderDate ? { order_date: draft.orderDate } : {}),
    customer_email: draft.customerEmail,
    items,
  };
}

export interface CreatedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  total: number;
  units: number;
}

/** create_order's structuredContent.order, or null. */
export function parseCreatedOrder(value: unknown): CreatedOrder | null {
  const o = (value as { order?: Record<string, unknown> } | null)?.order;
  if (!o || !isString(o.order_number) || !isString(o.order_date) || !isString(o.customer) || !isNumber(o.total) || !isNumber(o.units)) {
    return null;
  }
  return { order_number: o.order_number, order_date: o.order_date, customer: o.customer, total: o.total, units: o.units };
}
