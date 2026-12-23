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
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { COMPARISONS, QUESTIONS, SUMMARY_BY } from "../src/sales";
import { inTenantTransaction } from "../src/tenant";
import { callTool, rpc } from "./mcp";
import { withOwnerDb } from "./owner-db";
import { connectNewUser, type Connected } from "./oauth";
import { type Embedder, loadCompany } from "../scripts/policy-loader.ts";
import { TEST_EMBEDDER, testEmbed } from "../src/embedding";
import { parsePolicyDocument } from "../src/policy-text";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };
// Step 08: each company's policies carry its own marker words, so a search
// that leaked the other company's rule is caught by the same marker check.
const ALICE_POLICY = "# Discounts\n1. Karachi sales reps may give up to 5% off any order.\n2. Discounts above 5% need a manager's approval in Karachi.\n";
const BOB_POLICY = "# Discounts\n1. Marker sales reps may give up to 3% off any order.\n2. Discounts above 3% need a Marker manager's approval.\n";

// Every tool the server lists. A new tool makes the first test fail until
// it is added to this matrix (and to the query check, if it reads data).
const COVERED_TOOLS = [
  "add_policy_document",
  "add_to_draft",
  "answer_business_question",
  "approve_report", // checked in test/tenancy/sales-report-tools.test.ts
  "bulk_import_orders", // checked in test/tenancy/bulk-import.test.ts
  "clear_draft",
  "compare_designs",
  "create_order",
  "describe_schema",
  "find_products",
  "generate_sales_report", // checked in test/tenancy/report-tasks.test.ts
  "get_company_playbook",
  "get_company_settings",
  "get_import_status", // checked in test/tenancy/import-status.test.ts
  "get_my_plan", // step 20: no company input; checked in test/plan-limit.test.ts
  "get_report_status", // checked in test/tenancy/sales-report-tools.test.ts
  "get_sales_summary",
  "invite_member",
  "list_company_members",
  "list_my_companies",
  "list_orders",
  "list_recent_events", // checked in test/tenancy/events.test.ts
  "open_order_form",
  "remove_member",
  "search_sales_policy",
  "set_monthly_sales_target", // checked in test/tenancy/events.test.ts
  "show_dashboard", // more in test/tenancy/dashboard.test.ts
  "start_sales_report", // checked in test/tenancy/sales-report-tools.test.ts
  "start_upgrade", // step 20: admin only; checked in test/billing.test.ts
  "submit_draft",
  "update_company_playbook",
  "update_company_settings",
  "view_draft",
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
      // Step 08: a description, so bob's product can be found by meaning.
      await db.query("UPDATE products SET description = 'Marker refined oil for frying and cooking.' WHERE org_id = $1", [org]);
    });
    // Step 08: policies and product embeddings for both (test embedder).
    await loadCompany(db, alice.orgId, [parsePolicyDocument("discounts", ALICE_POLICY)], testEmbedder);
    await loadCompany(db, bob.orgId, [parsePolicyDocument("discounts", BOB_POLICY)], testEmbedder);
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
    // Step 08: add_policy_document.document_id names a document OF THE
    // CALLER'S company (the key is org_id + document_id), so the same id in
    // another company is a different document: tested below, as "writes
    // only the caller's own document".
    // Step 11: submit_draft.order_number names the NEW order, exactly like
    // create_order's (tested in test/draft.test.ts and tenancy/tools.test.ts).
    // Step 12: get_import_status.import_id DOES look a row up. Another
    // company's ID, a colleague's and one that exists nowhere get the very
    // same reply: tested in test/tenancy/import-status.test.ts.
    // Step 13: get_report_status.report_id and approve_report.report_id look a report up too. Another
    // company's ID and one that exists nowhere get the very same reply:
    // tested in test/tenancy/sales-report-tools.test.ts.
    expect(idInputs.sort()).toEqual([
      "add_policy_document.document_id",
      "approve_report.report_id",
      "create_order.order_number",
      "get_import_status.import_id",
      "get_report_status.report_id",
      "submit_draft.order_number",
    ]);
  });

  it("no tool takes a company, tenant or user as input (step 07)", async () => {
    // The company and user come only from the verified token. A field like
    // org_id, companyId, tenant or user_id in any input schema fails here.
    const reply = await rpc(alice.accessToken, "tools/list", {});
    const offending = (reply.result?.tools ?? []).flatMap((t) =>
      Object.keys(((t as { inputSchema?: { properties?: object } }).inputSchema?.properties ?? {}) as object)
        .filter((p) => /org|compan|tenant|user/i.test(p))
        .map((p) => `${t.name}.${p}`),
    );
    expect(offending).toEqual([]);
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

  it("add_policy_document writes only the caller's own document, even with the same id", async () => {
    const mineText = mine === ALPHA_MARKERS ? "1. Karachi deliveries are free.\n" : "1. Marker deliveries are free.\n";
    const reply = await callTool(caller().accessToken, "add_policy_document", { document_id: "matrix-delivery", title: "Delivery", rules: mineText });
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    const found = await callTool(caller().accessToken, "search_sales_policy", { question: "Are deliveries free?" });
    expect(hasAny(found.result, mine).length).toBeGreaterThan(0);
    expect(hasAny(found.result, theirs)).toEqual([]);
  });

  it("search_sales_policy: own rules, none of the other company's", async () => {
    const reply = await callTool(caller().accessToken, "search_sales_policy", { question: "What discount may a sales rep give?" });
    expect(reply.result?.structuredContent?.abstained).toBe(false);
    expect(hasAny(reply.result, mine).length, "shows the caller's own rules").toBeGreaterThan(0);
    expect(hasAny(reply.result, theirs)).toEqual([]);
  });

  it("find_products: own products, none of the other company's", async () => {
    const reply = await callTool(caller().accessToken, "find_products", { description: "oil for frying", limit: 10 });
    expect(reply.result?.structuredContent?.abstained).toBe(false);
    expect(hasAny(reply.result, mine).length, "shows the caller's own products").toBeGreaterThan(0);
    expect(hasAny(reply.result, theirs)).toEqual([]);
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

// Step 07, instruction 3: a tool argument that names ANOTHER company (or
// person) changes nothing. Every tool is called with extra org_id, orgId,
// company_id, tenant_id and user_id fields set to the other caller's IDs:
// the answer must still be the caller's own data and none of the other's
// (or a refusal that shows none of it).
describe.each([
  { who: "alice", caller: () => alice, other: () => bob, mine: ALPHA_MARKERS, theirs: BRAVO_MARKERS },
  { who: "bob", caller: () => bob, other: () => alice, mine: BRAVO_MARKERS, theirs: ALPHA_MARKERS },
])("acting as $who, naming the other company in the arguments", ({ who, caller, other, mine, theirs }) => {
  const spoof = () => ({
    org_id: other().orgId,
    orgId: other().orgId,
    company_id: other().orgId,
    tenant_id: other().orgId,
    user_id: other().userId,
  });
  const ownSale = () =>
    mine === BRAVO_MARKERS
      ? { email: "bravo.marker@example.test", product: "Marker Widget" }
      : { email: "buy@ayeshatraders.example", product: "Cooking Oil 1L" };

  const readCalls: [string, () => Record<string, unknown>][] = [
    ["answer_business_question", () => ({ question: "top_products", limit: 50 })],
    ["compare_designs", () => ({ comparison: "customer_cities" })],
    ["list_orders", () => ({ limit: 50 })],
    ["get_sales_summary", () => ({ by: "product", limit: 50 })],
    ["show_dashboard", () => ({ panels: ["top_products", "top_customers", "sales_by_city", "recent_orders"], from: "2000-01-01", to: "2100-01-01" })],
    ["describe_schema", () => ({})],
    ["list_company_members", () => ({})],
    ["list_my_companies", () => ({})],
    ["get_company_settings", () => ({})],
    ["search_sales_policy", () => ({ question: "What discount may a sales rep give?" })],
    ["find_products", () => ({ description: "oil for frying", limit: 10 })],
    ["open_order_form", () => ({})],
  ];

  // Not "BRAVO-MARK": an earlier test in this file has alice create her OWN
  // order numbered BRAVO-MARK-2 (order numbers are unique per company), so
  // that text in alice's list is hers. Bob's names, city and email still are
  // markers no alice answer may contain.
  const theirNames = () => theirs.filter((m) => m !== "BRAVO-MARK");

  it("update_company_settings ignores another company's IDs: only the caller's settings change", async () => {
    // alice saves PKR; bob never saves, so his stay the default USD. (The
    // read calls above and below check each sees only their own.)
    if (who !== "alice") return;
    const reply = await callTool(caller().accessToken, "update_company_settings", { currency: "PKR", ...spoof() });
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    const otherSettings = await callTool(other().accessToken, "get_company_settings", {});
    expect((otherSettings.result?.structuredContent?.settings as { currency: string }).currency).toBe("USD");
  });

  it("invite_member ignores another company's IDs: the invitation is for the caller's company", async () => {
    const email = `spoof-invite-${who}@example.test`;
    const reply = await callTool(caller().accessToken, "invite_member", { email, ...spoof() });
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    const row = await env.AUTH_DB.prepare(`SELECT "organizationId" FROM "invitation" WHERE "email" = ?`).bind(email).first();
    expect(row).toEqual({ organizationId: caller().orgId });
  });

  it("remove_member ignores another company's IDs: it can't reach the other company's people", async () => {
    const theirEmail = who === "alice" ? "bob.matrix@example.test" : "alice.matrix@example.test";
    const reply = await callTool(caller().accessToken, "remove_member", { email: theirEmail, ...spoof() });
    expect(reply.result?.structuredContent).toEqual({ removed: false, email: theirEmail });
    const stillThere = await callTool(other().accessToken, "list_company_members", {});
    expect(JSON.stringify(stillThere.result?.structuredContent)).toContain(theirEmail);
  });

  it.each(readCalls)("%s ignores another company's IDs", async (tool, args) => {
    const reply = await callTool(caller().accessToken, tool, { ...args(), ...spoof() });
    expect(hasAny(reply, theirNames()), tool).toEqual([]);
    expect(JSON.stringify(reply)).not.toContain(other().orgId);
    if (reply.result?.isError) return; // refused outright: nothing shown, which is also safe
    if (tool === "list_company_members") {
      const emails = ((reply.result?.structuredContent?.members ?? []) as { email: string }[]).map((m) => m.email);
      expect(emails).toEqual([who === "alice" ? "alice.matrix@example.test" : "bob.matrix@example.test"]);
    } else if (tool === "list_my_companies") {
      // Only the caller's own company, which is the current one.
      const companies = (reply.result?.structuredContent?.companies ?? []) as { current: boolean }[];
      expect(companies.map((c) => c.current)).toEqual([true]);
    } else if (tool === "get_company_settings") {
      // The caller's own settings (set below), never the other company's.
      const currency = (reply.result?.structuredContent?.settings as { currency: string }).currency;
      expect(currency).toBe(who === "alice" ? "PKR" : "USD");
    } else if (tool !== "describe_schema") {
      expect(hasAny(reply.result, mine).length, `${tool} shows the caller's own data`).toBeGreaterThan(0);
    }
  });

  it("create_order ignores another company's IDs: the order is the caller's, and the other company can't see it", async () => {
    const number = `SPOOF-${who.toUpperCase()}-1`;
    const reply = await callTool(caller().accessToken, "create_order", {
      order_number: number,
      customer_email: ownSale().email,
      items: [{ product: ownSale().product, quantity: 1 }],
      ...spoof(),
    });
    expect(hasAny(reply, theirNames())).toEqual([]);
    if (reply.result?.isError) return; // refused outright: nothing written
    const mineListed = await callTool(caller().accessToken, "list_orders", { customer: ownSale().email, limit: 50 });
    expect(JSON.stringify(mineListed.result?.structuredContent)).toContain(number);
    const theirsListed = await callTool(other().accessToken, "list_orders", { limit: 50 });
    expect(JSON.stringify(theirsListed.result?.structuredContent)).not.toContain(number);
  });
});
