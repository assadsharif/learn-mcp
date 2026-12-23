// Cross-tenant attempts through EVERY tool (step 07, instruction 7).
// Company A (shared tier) attacks company B (dedicated tier, plus decoy rows
// beside A in the shared database): B's company id in every place an
// argument could carry it, B's order numbers, customer and product. Every
// attempt must show nothing of B and change nothing of B's.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PANELS } from "../../src/dashboard";
import { COMPARISONS, QUESTIONS, SUMMARY_BY } from "../../src/sales";
import { callTool, rpc } from "../mcp";
import { A_MARKERS, type Companies, tracesOfB, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("tools");
});

// bulk_import_orders (step 12) must not really queue anything here: these tests
// look at its answer. What it sends is checked in bulk-import.test.ts.
beforeEach(() => {
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async () => ({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }));
  // Nor start a real report run (step 13): the run itself is tested in
  // sales-report-workflow.test.ts, and its tools in sales-report-tools.test.ts.
  vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async () => ({}) as WorkflowInstance);
});

// Every field name a model (or an attacker) might try to name a company or
// person with. No tool's schema has any of them (data-matrix.test.ts checks
// that); here they are sent anyway, set to B.
const spoof = () => ({
  org_id: c.bAdmin.orgId,
  orgId: c.bAdmin.orgId,
  organizationId: c.bAdmin.orgId,
  company_id: c.bAdmin.orgId,
  tenant_id: c.bAdmin.orgId,
  user_id: c.bAdmin.userId,
});

// One or more attacks per tool. A tool missing here fails the first test.
const ATTACKS: Record<string, () => Record<string, unknown>[]> = {
  answer_business_question: () => QUESTIONS.map((question) => ({ question, limit: 50, days: 1, ...spoof() })),
  compare_designs: () => COMPARISONS.map((comparison) => ({ comparison, ...spoof() })),
  get_sales_summary: () => SUMMARY_BY.map((by) => ({ by, limit: 50, ...spoof() })),
  list_orders: () => [
    { limit: 50, ...spoof() },
    ...c.b.orderNumbers.map((n) => ({ customer: n, ...spoof() })),
    { customer: c.b.customerEmail, ...spoof() },
    { customer: "Bravo", ...spoof() },
    { product: c.b.product, ...spoof() },
  ],
  describe_schema: () => [spoof()],
  // Step 08: searches by meaning. B's own words as the question, too.
  search_sales_policy: () => [
    { question: "What discount may I give?", ...spoof() },
    { question: "Bravo discounts and Bravo returns", ...spoof() },
  ],
  // A writes its OWN document; B's must stay as it was (add-policy.test.ts).
  add_policy_document: () => [{ document_id: "tools-probe", title: "Probe", rules: "1. A's own probe rule.\n", ...spoof() }],
  find_products: () => [
    { description: "oil for frying", limit: 10, ...spoof() },
    { description: c.b.product, limit: 10, ...spoof() },
  ],
  list_company_members: () => [spoof()],
  list_my_companies: () => [spoof()],
  // Step 09: the order form's lists.
  open_order_form: () => [spoof()],
  get_company_settings: () => [spoof()],
  // Step 10: the company playbook (B's is checked in test/playbook.test.ts).
  get_company_playbook: () => [spoof()],
  // The write tools get their own checks below; these are the "shows
  // nothing of B" half.
  create_order: () => [
    { order_number: "TENANCY-A-1", customer_email: c.b.customerEmail, items: [{ product: "Cooking Oil 1L", quantity: 1 }], ...spoof() },
    { order_number: "TENANCY-A-2", customer_email: "buy@ayeshatraders.example", items: [{ product: c.b.product, quantity: 1 }], ...spoof() },
  ],
  // Step 12: B's customer and product are just text in A's file here.
  bulk_import_orders: () => [
    { csv: `order_number,order_date,customer_email,product,quantity\nTENANCY-IMP-1,2025-01-15,${c.b.customerEmail},${c.b.product},1`, ...spoof() },
  ],
  // Looking up B's real import is tested in import-status.test.ts.
  get_import_status: () => [spoof(), { import_id: crypto.randomUUID(), ...spoof() }],
  // Step 20: takes no input at all, so there is nothing to spoof. It only ever
  // reads the caller's own company (checked in test/plan-limit.test.ts).
  get_my_plan: () => [{}],
  // Step 20: an admin of A asks for an upgrade for A only; the company comes from the token.
  start_upgrade: () => [{ plan: "pro" }],
  // Step 13: a report for A's own company; B's real report is looked up in
  // sales-report-tools.test.ts.
  // Step 20: every panel, over all time. Panels are checked one by one in
  // dashboard.test.ts.
  show_dashboard: () => PANELS.map((panel) => ({ panels: [panel], from: "2000-01-01", to: "2100-01-01", ...spoof() })),
  start_sales_report: () => [{ year: 2025, confirm_large: true, ...spoof() }],
  // Step 14: the same for the task tool; B's attacks on A's task are in
  // report-tasks.test.ts.
  generate_sales_report: () => [{ from_month: "2026-01", to_month: "2026-02", ...spoof() }],
  get_report_status: () => [spoof(), { report_id: crypto.randomUUID(), ...spoof() }],
  approve_report: () => [{ report_id: crypto.randomUUID(), ...spoof() }],
  update_company_settings: () => [{ currency: "PKR", ...spoof() }],
  update_company_playbook: () => [{ sales_targets: ["Tenancy target for A"], ...spoof() }],
  invite_member: () => [{ email: `invitee.tools@tenancy.test`, ...spoof() }],
  remove_member: () => [{ email: c.bAdmin.email, ...spoof() }],
  // Step 11: the draft order, kept in the CALLER's UserState object. B's
  // product and customer are just unknown names to A's draft.
  add_to_draft: () => [{ product: c.b.product, quantity: 1, customer_email: c.b.customerEmail, ...spoof() }],
  view_draft: () => [spoof()],
  clear_draft: () => [spoof()],
  submit_draft: () => [{ order_number: "TENANCY-DRAFT-1", customer_email: c.b.customerEmail, ...spoof() }],
  // Step 15: the outbox is read under A's company only; since=0 and every
  // type ask for "everything there is". The target is A's own setting.
  list_recent_events: () => [{ since: "0", limit: 50, ...spoof() }, { types: ["order.created", "sales.threshold_reached"], ...spoof() }],
  set_monthly_sales_target: () => [{ ...spoof() }, { target: 4242, ...spoof() }],
};

describe("every tool, called by company A with company B's IDs and names", () => {
  it("covers exactly the tools the server lists", async () => {
    const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
    expect(reply.result?.tools?.map((t) => t.name).sort()).toEqual(Object.keys(ATTACKS).sort());
  });

  it.each(Object.keys(ATTACKS).sort())("%s shows nothing of B", async (tool) => {
    for (const args of ATTACKS[tool]!()) {
      const reply = await callTool(c.aAdmin.accessToken, tool, args);
      expect(tracesOfB(reply, c.bAdmin.orgId, args), `${tool} ${JSON.stringify(args)}`).toEqual([]);
    }
  });

  it("the read tools still answer with A's own data (so the checks above aren't empty)", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "list_orders", { limit: 50, ...spoof() });
    expect(A_MARKERS.some((m) => JSON.stringify(reply).includes(m))).toBe(true);
  });
});

describe("guessed order numbers, customers and products", () => {
  it("list_orders finds none of B's orders, by number, customer or product", async () => {
    for (const args of [...c.b.orderNumbers.map((n) => ({ customer: n })), { customer: c.b.customerEmail }, { product: c.b.product }]) {
      const reply = await callTool(c.aAdmin.accessToken, "list_orders", args);
      expect(reply.result?.structuredContent?.orders, JSON.stringify(args)).toEqual([]);
    }
  });

  it("create_order treats B's customer and product exactly like ones that exist nowhere", async () => {
    const attempt = async (email: string, product: string, hide: string) => {
      const reply = await callTool(c.aAdmin.accessToken, "create_order", {
        order_number: "TENANCY-GUESS-1",
        customer_email: email,
        items: [{ product, quantity: 1 }],
      });
      expect(reply.result?.isError).toBe(true);
      return (reply.result?.content?.[0]?.text ?? "").replace(hide, "<x>");
    };
    expect(await attempt(c.b.customerEmail, "Cooking Oil 1L", c.b.customerEmail)).toBe(
      await attempt("nobody@nowhere.test", "Cooking Oil 1L", "nobody@nowhere.test"),
    );
    expect(await attempt("buy@ayeshatraders.example", c.b.product, c.b.product)).toBe(
      await attempt("buy@ayeshatraders.example", "Ghost Widget", "Ghost Widget"),
    );
  });

  it("B's order number is just a free number to A, and A's new order never reaches B", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "create_order", {
      order_number: "BRAVO-1",
      customer_email: "buy@ayeshatraders.example",
      items: [{ product: "Cooking Oil 1L", quantity: 1 }],
    });
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    // B still has exactly its own two orders, with its own customer.
    const bOrders = await callTool(c.bAdmin.accessToken, "list_orders", { limit: 50 });
    const rows = (bOrders.result?.structuredContent?.orders ?? []) as { order_number: string; customer: string }[];
    expect(rows.map((o) => o.order_number).sort()).toEqual(["BRAVO-1", "BRAVO-2"]);
    expect(rows.every((o) => o.customer === "Bravo Traders")).toBe(true);
  });
});

describe("the write tools change only company A", () => {
  it("update_company_settings: A's change never touches B's settings", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "update_company_settings", { currency: "GBP", ...spoof() });
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    const bSettings = await callTool(c.bAdmin.accessToken, "get_company_settings", {});
    expect(bSettings.result?.structuredContent?.settings).toMatchObject({ currency: "EUR", fiscalYearStartMonth: 4, salesThreshold: 4242 });
  });

  it("invite_member: the invitation is to A, whatever the arguments say", async () => {
    const email = "invitee2.tools@tenancy.test";
    await callTool(c.aAdmin.accessToken, "invite_member", { email, ...spoof() });
    const row = await env.AUTH_DB.prepare(`SELECT "organizationId" FROM "invitation" WHERE "email" = ?`).bind(email).first();
    expect(row).toEqual({ organizationId: c.aAdmin.orgId });
  });

  it("remove_member: A's admin can't remove B's admin from B", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "remove_member", { email: c.bAdmin.email, ...spoof() });
    expect(reply.result?.structuredContent).toEqual({ removed: false, email: c.bAdmin.email });
    const bMembers = await callTool(c.bAdmin.accessToken, "list_company_members", {});
    expect(JSON.stringify(bMembers.result?.structuredContent)).toContain(c.bAdmin.email);
  });
});
