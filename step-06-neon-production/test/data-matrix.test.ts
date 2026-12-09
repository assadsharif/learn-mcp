// The data matrix, tools half (book lesson 19.12): act as one company
// through /mcp against EVERY tool, with every option, and prove each answer
// holds that company's own data and nothing of the other company's. (The
// tables half is test/node/data-matrix.test.ts.)
//
// The people:
//   alice  her company holds a copy of the demo sales (names like
//          "Ayesha Traders", "Cooking Oil 1L")
//   bob    another company, whose rows all carry the word "Marker", so any
//          trace of them in alice's answers is easy to spot
//
// Each tool is checked both ways round: alice sees no "Marker", bob sees
// none of alice's names. And each must show the caller's OWN data, so a tool
// whose query ran outside forTenant (no company set: row-level security
// hides everything) fails here too, instead of passing with empty answers.
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { COMPARISONS, QUESTIONS, SUMMARY_BY } from "../src/sales";
import { inTenantTransaction } from "../src/tenant";
import { callTool, rpc } from "./mcp";
import { withOwnerDb } from "./owner-db";
import { connectNewUser, type Connected } from "./oauth";

// Every tool the server lists. A new tool makes the first test fail until
// it is added to this matrix (and to the query check, if it reads data).
const COVERED_TOOLS = [
  "answer_business_question",
  "compare_designs",
  "create_order",
  "describe_schema",
  "get_sales_summary",
  "list_company_members",
  "list_orders",
];

const BRAVO_MARKERS = ["Marker", "BRAVO-MARK", "markerabad", "bravo.marker@"];
const ALPHA_MARKERS = ["Ayesha", "Cooking Oil", "Karachi"];

let alice: Connected;
let bob: Connected;

beforeAll(async () => {
  alice = await connectNewUser("alice.matrix@example.test");
  bob = await connectNewUser("bob.matrix@example.test");
  await withOwnerDb(async (db) => {
    await seedCompany(db, alice.orgId);
    // Bob's rows, written as bob's company (the owner is held by the
    // policies too). Every name carries a marker.
    await inTenantTransaction(db, bob.orgId, async () => {
      const org = bob.orgId;
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Marker Traders', 'bravo.marker@example.test', 'Markerabad')", [org]);
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Marker Category')", [org]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1, category_id, 'Marker Widget', 99 FROM categories WHERE org_id = $1`,
        [org],
      );
      // Two orders at two prices, so price_changes has an answer for bob too.
      await db.query(
        `INSERT INTO orders (org_id, order_number, order_date, customer_id)
         SELECT $1, n, DATE '2025-06-01', customer_id FROM customers, unnest(ARRAY['BRAVO-MARK-1', 'BRAVO-MARK-2']) AS n
         WHERE org_id = $1`,
        [org],
      );
      await db.query(
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT $1, o.order_id, p.product_id, 3, CASE o.order_number WHEN 'BRAVO-MARK-1' THEN 99 ELSE 89 END
         FROM orders o JOIN products p USING (org_id) WHERE o.org_id = $1`,
        [org],
      );
      await db.query(
        `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email, customer_city,
           product_name, category, unit_price, quantity)
         VALUES ($1, 'BRAVO-MARK-1', '2025-06-01', 'Marker Traders', 'bravo.marker@example.test', 'Markerabad',
                 'Marker Widget', 'Marker Category', '99.00', '3')`,
        [org],
      );
    });
  });
});

const json = (value: unknown) => JSON.stringify(value).toLowerCase();
const hasAny = (value: unknown, markers: string[]) => markers.filter((m) => json(value).includes(m.toLowerCase()));

type Rows = Record<string, string | number | null>[];

// "Shows the caller's own data": rows came back, and they aren't the
// all-zero row average_order_value gives a company with no orders.
function ownDataSeen(rows: Rows): boolean {
  if (rows.length === 0) return false;
  return rows.some((r) => Object.values(r).some((v) => typeof v === "string" || (typeof v === "number" && v !== 0)));
}

describe("the matrix covers every tool", () => {
  it("lists exactly the tools this matrix checks", async () => {
    const reply = await rpc(alice.accessToken, "tools/list", {});
    expect(reply.result?.tools?.map((t) => t.name).sort()).toEqual(COVERED_TOOLS);
  });

  it("the only ID-like input is create_order's NEW order number (lesson 19.10)", async () => {
    // A tool that LOOKS a row up by ID needs a test that another company's ID
    // and an ID that exists nowhere get the very same reply. create_order's
    // order_number names a new order and is unique per company, so another
    // company using the same number changes nothing: tested below, as
    // "another company's order number is free here".
    const reply = await rpc(alice.accessToken, "tools/list", {});
    const idInputs = (reply.result?.tools ?? []).flatMap((t) =>
      Object.keys(((t as { inputSchema?: { properties?: object } }).inputSchema?.properties ?? {}) as object)
        .filter((p) => /(_?id|_number)$/i.test(p))
        .map((p) => `${t.name}.${p}`),
    );
    expect(idInputs).toEqual(["create_order.order_number"]);
  });
});

describe.each([
  { who: "alice", caller: () => alice, mine: ALPHA_MARKERS, theirs: BRAVO_MARKERS },
  { who: "bob", caller: () => bob, mine: BRAVO_MARKERS, theirs: ALPHA_MARKERS },
])("acting as $who", ({ caller, mine, theirs }) => {
  it.each(QUESTIONS)("answer_business_question %s: own data, none of the other company's", async (question) => {
    const reply = await callTool(caller().accessToken, "answer_business_question", { question, limit: 50, days: 1 });
    expect(reply.result?.isError, question).toBeFalsy();
    const rows = (reply.result?.structuredContent?.rows ?? []) as Rows;
    expect(ownDataSeen(rows), `${question} shows the caller's own data`).toBe(true);
    expect(hasAny(reply.result, theirs)).toEqual([]);
  });

  it.each(COMPARISONS)("compare_designs %s: own data, none of the other company's", async (comparison) => {
    const reply = await callTool(caller().accessToken, "compare_designs", { comparison });
    expect(reply.result?.isError, comparison).toBeFalsy();
    const result = reply.result?.structuredContent as { flat: Rows; normalized: Rows };
    expect(ownDataSeen(result.normalized), `${comparison} shows the caller's own data`).toBe(true);
    expect(hasAny(reply.result, theirs)).toEqual([]);
  });

  it("list_orders: own orders, none of the other company's", async () => {
    const reply = await callTool(caller().accessToken, "list_orders", { limit: 50 });
    expect(reply.result?.isError).toBeFalsy();
    const orders = (reply.result?.structuredContent?.orders ?? []) as Rows;
    expect(ownDataSeen(orders), "list_orders shows the caller's own orders").toBe(true);
    expect(hasAny(reply.result, mine).length).toBeGreaterThan(0);
    expect(hasAny(reply.result, theirs)).toEqual([]);
  });

  it("list_orders filtered by one of the OTHER company's customers or products finds nothing", async () => {
    for (const args of [{ customer: theirs[0] }, { product: theirs[0] }]) {
      const reply = await callTool(caller().accessToken, "list_orders", args);
      expect(reply.result?.structuredContent?.orders, JSON.stringify(args)).toEqual([]);
    }
  });

  it.each(SUMMARY_BY)("get_sales_summary by %s: own data, none of the other company's", async (by) => {
    const reply = await callTool(caller().accessToken, "get_sales_summary", { by, limit: 50 });
    expect(reply.result?.isError, by).toBeFalsy();
    const groups = (reply.result?.structuredContent?.groups ?? []) as Rows;
    expect(ownDataSeen(groups), `${by} shows the caller's own data`).toBe(true);
    expect(hasAny(reply.result, theirs)).toEqual([]);
  });

  it("create_order: another company's customer or product gets the reply of one that exists nowhere", async () => {
    const other = theirs === BRAVO_MARKERS ? { email: "bravo.marker@example.test", product: "Marker Widget" } : { email: "buy@ayeshatraders.example", product: "Cooking Oil 1L" };
    const own = mine === BRAVO_MARKERS ? { email: "bravo.marker@example.test", product: "Marker Widget" } : { email: "buy@ayeshatraders.example", product: "Cooking Oil 1L" };
    const attempt = async (email: string, product: string, swap: string) => {
      const reply = await callTool(caller().accessToken, "create_order", { order_number: "MATRIX-NEW-1", customer_email: email, items: [{ product, quantity: 1 }] });
      expect(reply.result?.isError).toBe(true);
      return (reply.result?.content?.[0]?.text ?? "").replace(swap, "<x>");
    };
    expect(await attempt(other.email, own.product, other.email)).toBe(await attempt("ghost@example.test", own.product, "ghost@example.test"));
    expect(await attempt(own.email, other.product, other.product)).toBe(await attempt(own.email, "Ghost Widget", "Ghost Widget"));
  });

  it("create_order: another company's order number is free here, and the new order is the caller's alone", async () => {
    const own = mine === BRAVO_MARKERS ? { email: "bravo.marker@example.test", product: "Marker Widget" } : { email: "buy@ayeshatraders.example", product: "Cooking Oil 1L" };
    // BRAVO-MARK-2 is bob's: alice may use it. For bob, use a number alice doesn't have.
    const number = mine === BRAVO_MARKERS ? "MATRIX-BOB-1" : "BRAVO-MARK-2";
    const reply = await callTool(caller().accessToken, "create_order", { order_number: number, customer_email: own.email, items: [{ product: own.product, quantity: 1 }] });
    expect(reply.result?.isError, reply.result?.content?.[0]?.text).toBeFalsy();
    expect(hasAny(reply.result, theirs)).toEqual(theirs === BRAVO_MARKERS ? ["BRAVO-MARK"] : []);
    // The other company doesn't see it.
    const otherCaller = caller() === alice ? bob : alice;
    const listed = await callTool(otherCaller.accessToken, "list_orders", { customer: own.email, limit: 50 });
    expect(listed.result?.structuredContent?.orders).toEqual([]);
  });

  it("compare_designs customer_cities names the caller's own customers", async () => {
    const reply = await callTool(caller().accessToken, "compare_designs", { comparison: "customer_cities" });
    expect(hasAny(reply.result?.structuredContent, mine).length).toBeGreaterThan(0);
  });

  it("describe_schema returns structure only: no rows of either company", async () => {
    const reply = await callTool(caller().accessToken, "describe_schema", {});
    expect(reply.result?.isError).toBeFalsy();
    expect(hasAny(reply.result, [...ALPHA_MARKERS, ...BRAVO_MARKERS])).toEqual([]);
  });

  it("list_company_members lists only the caller's own company", async () => {
    const reply = await callTool(caller().accessToken, "list_company_members", {});
    const emails = ((reply.result?.structuredContent?.members ?? []) as { email: string }[]).map((m) => m.email);
    expect(emails).toEqual([caller() === alice ? "alice.matrix@example.test" : "bob.matrix@example.test"]);
  });
});
