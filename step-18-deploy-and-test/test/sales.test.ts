// The three sales tools, end to end: a real signed-in user calls /mcp, the
// Worker queries the Docker Postgres test database (migrations 001 to 003
// applied by global-setup), and we check the answers.
//
// Every expected number is worked out ANOTHER way, straight from the 1NF
// lines (staging.sales_lines_1nf), not from the normalized tables the tools
// read. A tool that joins wrongly, double counts or forgets the company
// filter can't agree with that by accident.
//
// The people:
//   alice  her company gets a copy of the demo sales (the seed script)
//   bob    another company with no sales at all
import { beforeAll, describe, expect, it } from "vitest";
import { DEMO_ORG, seedCompany } from "../scripts/seed.ts";
import { inTenantTransaction } from "../src/tenant";
import { withOwnerDb } from "./owner-db";
import { callTool, rpc, textOf } from "./mcp";
import { connectNewUser, type Connected } from "./oauth";

type Rows = Record<string, string | number | null>[];

let alice: Connected;
let bob: Connected;

// The truth, from the 1NF lines of the demo company.
let expected: {
  revenue: number;
  orders: number;
  months: number;
  topCustomer: { email: string; revenue: number };
  topProduct: { name: string; revenue: number };
};

beforeAll(async () => {
  alice = await connectNewUser("alice.sales@example.test");
  bob = await connectNewUser("bob.sales@example.test");

  await withOwnerDb(async (db) => {
    await seedCompany(db, alice.orgId);
    // Read as the demo company: row-level security holds the owner too.
    await inTenantTransaction(db, DEMO_ORG, async () => {
      const one = async <T>(sql: string) => (await db.query(sql, [DEMO_ORG])).rows[0] as T;
      const totals = await one<{ revenue: number; orders: number; months: number }>(
        `SELECT sum(quantity * unit_price)::float8 AS revenue, count(DISTINCT order_number)::int AS orders,
                count(DISTINCT date_trunc('month', order_date))::int AS months
         FROM staging.sales_lines_1nf WHERE org_id = $1`,
      );
      const topCustomer = await one<{ email: string; revenue: number }>(
        `SELECT customer_email AS email, sum(quantity * unit_price)::float8 AS revenue
         FROM staging.sales_lines_1nf WHERE org_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
      );
      const topProduct = await one<{ name: string; revenue: number }>(
        `SELECT product_name AS name, sum(quantity * unit_price)::float8 AS revenue
         FROM staging.sales_lines_1nf WHERE org_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
      );
      expected = { ...totals, topCustomer, topProduct };
    });
  });
});

const ask = (who: Connected, args: Record<string, unknown>) => callTool(who.accessToken, "answer_business_question", args);
const rowsOf = (reply: Awaited<ReturnType<typeof ask>>) => (reply.result?.structuredContent?.rows ?? []) as Rows;
const sum = (rows: Rows, key: string) => Math.round(rows.reduce((t, r) => t + Number(r[key]), 0) * 100) / 100;

describe("the sales tools are listed as read-only", () => {
  it("lists all three with readOnlyHint", async () => {
    const reply = await rpc(alice.accessToken, "tools/list", {});
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = reply.result?.tools?.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.annotations?.destructiveHint).toBe(false);
    }
  });
});

describe("describe_schema", () => {
  it("describes the five tables with their keys and links, and no data", async () => {
    const reply = await callTool(alice.accessToken, "describe_schema", {});
    const tables = reply.result?.structuredContent?.tables as {
      table: string;
      primaryKey: string[];
      foreignKeys: { columns: string[]; references: string }[];
    }[];
    expect(tables.map((t) => t.table)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    // Every link carries the company, so no row can point at another company's row.
    for (const t of tables) for (const fk of t.foreignKeys) expect(fk.columns[0]).toBe("org_id");
    expect(JSON.stringify(reply.result?.structuredContent)).not.toContain("Ayesha");
  });
});

describe("answer_business_question matches totals worked out another way", () => {
  it("monthly_revenue adds up to the sheet's total revenue, over 12 months", async () => {
    const rows = rowsOf(await ask(alice, { question: "monthly_revenue" }));
    expect(rows).toHaveLength(expected.months);
    expect(sum(rows, "revenue")).toBe(expected.revenue);
    expect(sum(rows, "orders")).toBe(expected.orders);
  });

  it("average_order_value is total revenue over the number of orders", async () => {
    const [row] = rowsOf(await ask(alice, { question: "average_order_value" }));
    expect(row?.orders).toBe(expected.orders);
    expect(row?.revenue).toBe(expected.revenue);
    expect(row?.average_order_value).toBe(Math.round((expected.revenue / expected.orders) * 100) / 100);
  });

  it("best_customers puts the right customer first and honours the limit", async () => {
    const rows = rowsOf(await ask(alice, { question: "best_customers", limit: 3 }));
    expect(rows).toHaveLength(3);
    expect(rows[0]?.revenue).toBe(expected.topCustomer.revenue);
  });

  it("top_products puts the right product first", async () => {
    const rows = rowsOf(await ask(alice, { question: "top_products", limit: 1 }));
    expect(rows[0]).toMatchObject({ product: expected.topProduct.name, revenue: expected.topProduct.revenue });
  });

  it("revenue_by_category and revenue_by_city both add up to the total", async () => {
    expect(sum(rowsOf(await ask(alice, { question: "revenue_by_category" })), "revenue")).toBe(expected.revenue);
    const cities = rowsOf(await ask(alice, { question: "revenue_by_city" }));
    expect(sum(cities, "revenue")).toBe(expected.revenue);
    // Ayesha Traders is counted once, in Karachi; Lahore has no customer left.
    expect(cities.map((r) => r.city)).not.toContain("Lahore");
  });

  it("price_changes finds cooking oil at 560 and 610", async () => {
    const rows = rowsOf(await ask(alice, { question: "price_changes" }));
    expect(rows).toEqual([{ product: "Cooking Oil 1L", list_price: 610, lowest_paid: 560, highest_paid: 610, prices: 2 }]);
  });

  it("product_sales_count lists all ten products, saffron with its one sale", async () => {
    const rows = rowsOf(await ask(alice, { question: "product_sales_count" }));
    expect(rows).toHaveLength(10);
    expect(rows.find((r) => r.product === "Saffron 1g")).toMatchObject({ order_lines: 1, units: 2 });
  });

  it("orders_per_month and customers_without_recent_orders answer from the same orders", async () => {
    expect(sum(rowsOf(await ask(alice, { question: "orders_per_month" })), "orders")).toBe(expected.orders);
    // Every sample order is in the past, so with days = 1 all 7 customers are "not recent".
    expect(rowsOf(await ask(alice, { question: "customers_without_recent_orders", days: 1 }))).toHaveLength(7);
  });
});

describe("compare_designs", () => {
  it("shows the sheet giving Ayesha Traders two cities, and the tables one", async () => {
    const reply = await callTool(alice.accessToken, "compare_designs", { comparison: "customer_cities" });
    const differences = reply.result?.structuredContent?.differences as string[];
    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain("Ayesha Traders");
    expect(differences[0]).toContain("Karachi, Lahore");
  });

  it("shows Ghee's two category spellings", async () => {
    const reply = await callTool(alice.accessToken, "compare_designs", { comparison: "product_categories" });
    expect((reply.result?.structuredContent?.differences as string[])[0]).toContain("Ghee 1kg");
  });

  it("shows the sheet can't sum its multi-product rows, while the tables give the full total", async () => {
    const reply = await callTool(alice.accessToken, "compare_designs", { comparison: "total_revenue" });
    const normalized = reply.result?.structuredContent?.normalized as Rows;
    expect(normalized[0]?.revenue).toBe(expected.revenue);
    expect(textOf(reply)).toContain("3 sheet rows hold several products");
  });
});

describe("another company sees none of these rows", () => {
  it("gives bob empty answers for every question", async () => {
    for (const question of ["monthly_revenue", "best_customers", "price_changes", "product_sales_count"]) {
      expect(rowsOf(await ask(bob, { question })), question).toEqual([]);
    }
    const [aov] = rowsOf(await ask(bob, { question: "average_order_value" }));
    expect(aov).toEqual({ orders: 0, revenue: 0, average_order_value: 0 });
  });

  it("shows bob nothing in compare_designs", async () => {
    const reply = await callTool(bob.accessToken, "compare_designs", { comparison: "customer_cities" });
    expect(reply.result?.structuredContent).toMatchObject({ flat: [], normalized: [], differences: [] });
  });

  it("ignores any attempt to name another company in the arguments", async () => {
    const reply = await ask(bob, { question: "monthly_revenue", org_id: alice.orgId, orgId: DEMO_ORG });
    expect(JSON.stringify(reply)).not.toContain("revenue\":");
    expect(rowsOf(reply)).toEqual([]);
  });
});

describe("bad input gets a clear error", () => {
  it("names the allowed questions when the question is unknown", async () => {
    const reply = await ask(alice, { question: "drop_all_tables" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("must be one of: monthly_revenue");
  });

  it("refuses a limit outside 1 to 50", async () => {
    const reply = await ask(alice, { question: "top_products", limit: 0 });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(/limit/i);
  });

  it("names the allowed comparisons when the comparison is unknown", async () => {
    const reply = await callTool(alice.accessToken, "compare_designs", { comparison: "everything" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("must be one of: customer_cities");
  });
});
