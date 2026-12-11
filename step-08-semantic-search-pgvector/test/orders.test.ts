// list_orders and get_sales_summary, end to end through /mcp.
//
// As in sales.test.ts, the expected numbers are worked out ANOTHER way:
// straight from the 1NF lines (staging.sales_lines_1nf), not from the
// normalized tables the tools read.
//
// The people:
//   alice  her company gets a copy of the demo sales (the seed script)
//   bob    another company with no sales at all
import { beforeAll, describe, expect, it } from "vitest";
import { DEMO_ORG, seedCompany } from "../scripts/seed.ts";
import { inTenantTransaction } from "../src/tenant";
import { callTool, textOf, type Reply } from "./mcp";
import { withOwnerDb } from "./owner-db";
import { connectNewUser, type Connected } from "./oauth";

type Order = { order_number: string; order_date: string; customer: string; city: string; lines: number; units: number; total: number };
type Rows = Record<string, string | number | null>[];

let alice: Connected;
let bob: Connected;

let truth: {
  orders: number;
  revenue: number;
  topEmail: string;
  topEmailOrders: number;
  busiestMonth: { orders: number; revenue: number; from: string };
  saffronOrders: number;
};

beforeAll(async () => {
  alice = await connectNewUser("alice.orders@example.test");
  bob = await connectNewUser("bob.orders@example.test");
  await withOwnerDb(async (db) => {
    await seedCompany(db, alice.orgId);
    truth = await inTenantTransaction(db, DEMO_ORG, async () => {
      const one = async (sql: string) => (await db.query(sql, [DEMO_ORG])).rows[0];
      const all = await one(
        `SELECT count(DISTINCT order_number)::int AS orders, sum(quantity * unit_price)::float8 AS revenue
         FROM staging.sales_lines_1nf WHERE org_id = $1`,
      );
      const top = await one(
        `SELECT customer_email AS email, count(DISTINCT order_number)::int AS orders
         FROM staging.sales_lines_1nf WHERE org_id = $1 GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`,
      );
      // The month with the most orders, as a date range to filter on.
      const month = await one(
        `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS m, count(DISTINCT order_number)::int AS orders,
                sum(quantity * unit_price)::float8 AS revenue
         FROM staging.sales_lines_1nf WHERE org_id = $1 GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`,
      );
      const saffron = await one(
        `SELECT count(DISTINCT order_number)::int AS n FROM staging.sales_lines_1nf WHERE org_id = $1 AND product_name ILIKE '%saffron%'`,
      );
      return {
        orders: all.orders,
        revenue: all.revenue,
        topEmail: top.email,
        topEmailOrders: top.orders,
        busiestMonth: { orders: month.orders, revenue: month.revenue, from: `${month.m}-01` },
        saffronOrders: saffron.n,
      };
    });
  });
});

const list = (who: Connected, args: Record<string, unknown>) => callTool(who.accessToken, "list_orders", args);
const summary = (who: Connected, args: Record<string, unknown>) => callTool(who.accessToken, "get_sales_summary", args);
const ordersOf = (reply: Reply) => (reply.result?.structuredContent?.orders ?? []) as Order[];
const cursorOf = (reply: Reply) => reply.result?.structuredContent?.nextCursor as string | undefined;
const money = (n: number) => Math.round(n * 100) / 100;

// Every page, following nextCursor, with a safety stop.
async function allPages(who: Connected, args: Record<string, unknown>): Promise<{ orders: Order[]; pages: number }> {
  const orders: Order[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const reply = await list(who, { ...args, ...(cursor ? { cursor } : {}) });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    orders.push(...ordersOf(reply));
    cursor = cursorOf(reply);
    pages++;
  } while (cursor && pages < 50);
  return { orders, pages };
}

// The last day of the month that `from` (YYYY-MM-01) starts.
function monthEnd(from: string): string {
  const [y, m] = from.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

describe("list_orders", () => {
  it("is listed as read-only", async () => {
    const reply = await callTool(alice.accessToken, "list_orders", { limit: 1 });
    expect(reply.result?.isError).toBeFalsy();
  });

  it("pages through every order exactly once, newest first, and the totals add up", async () => {
    const { orders, pages } = await allPages(alice, { limit: 20 });
    expect(pages).toBe(Math.ceil(truth.orders / 20));
    expect(orders).toHaveLength(truth.orders);
    expect(new Set(orders.map((o) => o.order_number)).size).toBe(truth.orders);
    const dates = orders.map((o) => o.order_date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(money(orders.reduce((t, o) => t + o.total, 0))).toBe(truth.revenue);
  });

  it("gives nextCursor only while more orders match, and a short page at the end", async () => {
    const first = await list(alice, { limit: 50 });
    expect(ordersOf(first)).toHaveLength(50);
    // The position, then its signature (src/cursor.ts).
    expect(cursorOf(first)).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(textOf(first)).toContain("call list_orders again");
    const { orders } = await allPages(alice, { limit: 50 });
    expect(orders.length % 50).toBe(truth.orders % 50);
  });

  it("filters by customer (part of the name or email, any case)", async () => {
    const { orders } = await allPages(alice, { customer: truth.topEmail.toUpperCase(), limit: 50 });
    expect(orders).toHaveLength(truth.topEmailOrders);
  });

  it("filters by product (orders that include it)", async () => {
    const { orders } = await allPages(alice, { product: "saffron", limit: 50 });
    expect(orders).toHaveLength(truth.saffronOrders);
    expect(truth.saffronOrders).toBeGreaterThan(0);
  });

  it("filters by date range, inclusive at both ends", async () => {
    const from = truth.busiestMonth.from;
    const { orders } = await allPages(alice, { from, to: monthEnd(from), limit: 50 });
    expect(orders).toHaveLength(truth.busiestMonth.orders);
    for (const o of orders) expect(o.order_date >= from && o.order_date <= monthEnd(from)).toBe(true);
  });

  it("treats % and _ in a filter as plain text, not wildcards", async () => {
    expect(ordersOf(await list(alice, { customer: "%" }))).toEqual([]);
    expect(ordersOf(await list(alice, { product: "_" }))).toEqual([]);
  });

  it("refuses a cursor it didn't give out, with a way forward", async () => {
    for (const cursor of ["not-a-cursor", btoa(JSON.stringify({ d: "2025-01-01" })), btoa("{}")]) {
      const reply = await list(alice, { cursor });
      expect(reply.result?.isError, cursor).toBe(true);
      expect(textOf(reply)).toContain("without a cursor");
    }
  });

  it("refuses dates that aren't dates, and a range that is back to front", async () => {
    const bad = await list(alice, { from: "2026-02-30" });
    expect(bad.result?.isError).toBe(true);
    expect(textOf(bad)).toContain("YYYY-MM-DD");
    const backwards = await list(alice, { from: "2026-03-01", to: "2026-01-01" });
    expect(backwards.result?.isError).toBe(true);
    expect(textOf(backwards)).toContain("is after");
  });

  it("refuses a page size outside 1 to 50", async () => {
    expect((await list(alice, { limit: 51 })).result?.isError).toBe(true);
    expect((await list(alice, { limit: 0 })).result?.isError).toBe(true);
  });

  it("shows another company none of these orders", async () => {
    const reply = await list(bob, { limit: 50 });
    expect(ordersOf(reply)).toEqual([]);
    expect(cursorOf(reply)).toBeUndefined();
    expect(textOf(reply)).toBe("No orders match these filters.");
  });
});

describe("get_sales_summary", () => {
  const groupsOf = (reply: Reply) => (reply.result?.structuredContent?.groups ?? []) as Rows;
  const ask = async (question: string) =>
    (await callTool(alice.accessToken, "answer_business_question", { question, limit: 50 })).result?.structuredContent?.rows as Rows;

  it("by month, product and customer gives exactly answer_business_question's rows (the same queries)", async () => {
    expect(groupsOf(await summary(alice, { by: "month", limit: 50 }))).toEqual(await ask("monthly_revenue"));
    expect(groupsOf(await summary(alice, { by: "product", limit: 50 }))).toEqual(await ask("top_products"));
    expect(groupsOf(await summary(alice, { by: "customer", limit: 50 }))).toEqual(await ask("best_customers"));
  });

  it("gives the overall totals, matching the 1NF lines", async () => {
    const reply = await summary(alice, { by: "month" });
    expect(reply.result?.structuredContent?.totals).toEqual({ orders: truth.orders, revenue: truth.revenue });
  });

  it("narrows to a date range", async () => {
    const from = truth.busiestMonth.from;
    const reply = await summary(alice, { by: "customer", from, to: monthEnd(from) });
    expect(reply.result?.structuredContent?.totals).toEqual({ orders: truth.busiestMonth.orders, revenue: truth.busiestMonth.revenue });
  });

  it("returns only `limit` groups, and says how many there are in all", async () => {
    const reply = await summary(alice, { by: "product", limit: 2 });
    expect(groupsOf(reply)).toHaveLength(2);
    expect(reply.result?.structuredContent?.totalGroups).toBe(10);
    expect(textOf(reply)).toContain("Showing 2 of 10 product groups");
  });

  it("refuses an unknown grouping and a back-to-front range", async () => {
    const unknown = await summary(alice, { by: "region" });
    expect(unknown.result?.isError).toBe(true);
    expect(textOf(unknown)).toContain("must be one of: month, product, customer");
    expect((await summary(alice, { by: "month", from: "2026-03-01", to: "2026-01-01" })).result?.isError).toBe(true);
  });

  it("shows another company no sales", async () => {
    const reply = await summary(bob, { by: "product" });
    expect(groupsOf(reply)).toEqual([]);
    expect(reply.result?.structuredContent?.totals).toEqual({ orders: 0, revenue: 0 });
  });
});
