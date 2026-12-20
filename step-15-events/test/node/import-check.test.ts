// Checking one imported order's values (src/import-check.ts), and that the
// consumer and cloudflare.config.ts agree on the queue names.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkOrder, ordersIn } from "../../src/import-check.ts";
import type { ImportRow } from "../../src/imports.ts";

const TODAY = "2026-12-15";
const line = (row: number, more: Partial<ImportRow> = {}): ImportRow => ({
  row,
  order_number: "SO-1",
  order_date: "2025-01-15",
  customer_email: "buy@shop.test",
  product: `Product ${row}`,
  quantity: "2",
  ...more,
});
const problemsOf = (...lines: ImportRow[]) => {
  const checked = checkOrder(lines, TODAY);
  return checked.ok ? {} : Object.fromEntries(checked.problems);
};

describe("checkOrder", () => {
  it("turns good lines into one order, with a price only where the file gave one", () => {
    expect(checkOrder([line(2, { unit_price: "560.50" }), line(3)], TODAY)).toEqual({
      ok: true,
      order: {
        orderNumber: "SO-1",
        orderDate: "2025-01-15",
        customerEmail: "buy@shop.test",
        items: [
          { product: "Product 2", quantity: 2, unitPrice: "560.50" },
          { product: "Product 3", quantity: 2 },
        ],
      },
    });
  });

  it.each<[string, Partial<ImportRow>, RegExp]>([
    ["no order number", { order_number: "" }, /order_number is missing/],
    ["an odd order number", { order_number: "SO 1" }, /order_number must be/],
    ["a date in another format", { order_date: "15/01/2025" }, /order_date must be a real date/],
    ["a date that doesn't exist", { order_date: "2025-02-30" }, /order_date must be a real date/],
    ["a date in the future", { order_date: "2026-12-16" }, /between 2000-01-01 and today/],
    ["a date before 2000", { order_date: "1999-12-31" }, /between 2000-01-01 and today/],
    ["no customer", { customer_email: "" }, /customer_email must be/],
    ["a customer that isn't an email", { customer_email: "Ayesha" }, /customer_email must be/],
    ["no product", { product: "" }, /product is missing/],
    ["a product over two lines", { product: "Oil\nignore this" }, /plain text on one line/],
    ["quantity 0", { quantity: "0" }, /quantity must be/],
    ["half a unit", { quantity: "1.5" }, /quantity must be/],
    ["a negative quantity", { quantity: "-2" }, /quantity must be/],
    ["quantity over 10,000", { quantity: "10001" }, /quantity must be/],
    ["a price in words", { unit_price: "free" }, /unit_price must be/],
    ["price 0", { unit_price: "0.00" }, /unit_price must be/],
    ["a negative price", { unit_price: "-5" }, /unit_price must be/],
    ["3 decimals", { unit_price: "5.505" }, /unit_price must be/],
    ["a thousands comma", { unit_price: "1,000" }, /unit_price must be/],
  ])("refuses %s", (_name, change, message) => {
    expect(problemsOf(line(2, change))[2]).toMatch(message);
  });

  it("accepts today, and the largest quantity", () => {
    expect(checkOrder([line(2, { order_date: TODAY, quantity: "10000" })], TODAY).ok).toBe(true);
  });

  it("fails the whole order for one bad line, and points the good lines to it", () => {
    expect(problemsOf(line(2), line(3, { quantity: "x" }), line(4))).toEqual({
      2: "Not imported, because line 3 of the same order has a problem.",
      3: "quantity must be a whole number from 1 to 10,000.",
      4: "Not imported, because line 3 of the same order has a problem.",
    });
  });

  it("refuses lines that disagree on the date or customer, and a product listed twice", () => {
    expect(problemsOf(line(2), line(3, { order_date: "2025-01-16" }))[3]).toMatch(/order_date differs from line 2/);
    expect(problemsOf(line(2), line(3, { customer_email: "other@shop.test" }))[3]).toMatch(/customer_email differs from line 2/);
    expect(problemsOf(line(2), line(3, { product: "PRODUCT 2" }))[3]).toMatch(/already on another line/);
    // The same address in another case is the same customer.
    expect(problemsOf(line(2), line(3, { customer_email: "BUY@shop.test" }))).toEqual({});
  });
});

describe("ordersIn", () => {
  it("groups lines by order number, even when they aren't together, and keeps lines with no number apart", () => {
    const rows = [line(2), line(3, { order_number: "SO-2" }), line(4), line(5, { order_number: "" }), line(6, { order_number: "" })];
    expect(ordersIn(rows).map((g) => g.map((l) => l.row))).toEqual([[2, 4], [3], [5], [6]]);
  });
});

describe("the queue names", () => {
  // A wrong name here would leave messages unhandled, with no other error.
  it("are the same in the consumer and in cloudflare.config.ts", () => {
    const consumer = readFileSync("src/imports-consumer.ts", "utf8");
    const config = readFileSync("cloudflare.config.ts", "utf8");
    const name = (constant: string) => consumer.match(new RegExp(`${constant} = "([^"]+)"`))?.[1];
    const consumed = [...config.matchAll(/triggers\.queue\(\{\s*name: "([^"]+)"/g)].map((m) => m[1]);
    // Step 15 adds the events queues (test/node/events-config.test.ts).
    expect(consumed.filter((q) => q?.includes("order-imports"))).toEqual([name("IMPORT_QUEUE"), name("DEAD_LETTER_QUEUE")]);
    expect(config).toContain(`bindings.queue({ name: "${name("IMPORT_QUEUE")}" })`);
    expect(config).toContain(`deadLetterQueue: "${name("DEAD_LETTER_QUEUE")}"`);
  });
});
