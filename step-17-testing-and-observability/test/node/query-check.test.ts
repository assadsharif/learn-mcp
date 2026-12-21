// The query check: does every tool query filter by company ITSELF?
//
// Row-level security hides another company's rows even from a query that
// forgot `WHERE org_id = $1`, so the data matrix can't see that mistake: the
// answers still come out right. But that query now leans on one safety net,
// and the day the net is off (a role with BYPASSRLS, like neondb_owner on
// Neon, a copied query in a script, a policy dropped by a migration) it
// returns every company's rows.
//
// So this check takes the net away: it runs every tool query as the test
// superuser, which skips row-level security, and compares the answer with
// the same query run the normal way (stockroom_app, company set). A query
// that filters by company itself gives the same answer both ways. A query
// that doesn't picks up the other company's rows and the answers differ.
//
// It covers every question, comparison and summary grouping the tools offer,
// read from src/sales.ts (so a new one is checked automatically), and
// list_orders with each filter and on a second page, and both searches by\n// meaning (step 08). describe_schema
// reads only the catalog (no company rows), so it has nothing to check here.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import { COMPARISONS, QUESTIONS, SUMMARY_BY, answerQuestion, compareDesigns, listOrders, salesSummary } from "../../src/sales.ts";
import { createOrder, readSavedOrder } from "../../src/orders.ts";
import { readSettings, writeSettings } from "../../src/settings.ts";
import { readPlaybook, writePlaybook } from "../../src/playbook.ts";
import { markSendFailed, markSent, recordImport, recordLines } from "../../src/import-store.ts";
import { readFailedRows, readProgress } from "../../src/import-status.ts";
import { inTenantTransaction, setTenant } from "../../src/tenant.ts";
import { appUrl, bypassUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";
import { type Embedder, loadCompany, readPolicyFolder } from "../../scripts/policy-loader.ts";
import { TEST_EMBEDDER, testEmbed } from "../../src/embedding.ts";
import { findProducts, searchPolicies } from "../../src/policy-search.ts";
import { readPolicyDocument, replacePolicyDocument } from "../../src/policy-store.ts";
import { parsePolicyDocument } from "../../src/policy-text.ts";
import { orderFormChoices } from "../../src/order-form.ts";
import { calendarYear, monthsOf } from "../../src/report-range.ts";
import { askToConfirmSize, cancelReport, createReport, lockReport, markStep, readReports, saveSummary, sizeConfirmed, stopReport, writeMonthLines, writeTotals } from "../../src/report-store.ts";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };

const NAME = `step17_querycheck_${process.pid}_test`;
const ALPHA = "org_qcheck_alpha01";
const BRAVO = "org_qcheck_bravo01";

let app: Client;
let superuser: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  const owner = await connect(ownerUrl(NAME));
  try {
    // Two companies with data, so a query without a company filter has
    // something extra to pick up (the demo company is a third).
    await seedCompany(owner, ALPHA);
    await seedCompany(owner, BRAVO);
    // Both companies have saved settings (step 07), so a settings query
    // without its own company filter has another row to pick up.
    for (const [org, currency] of [[ALPHA, "PKR"], [BRAVO, "EUR"]] as const) {
      await inTenantTransaction(owner, org, () =>
        owner.query(
          "INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, $2, 7, 5000, 'qcheck')",
          [org, currency],
        ),
      );
      // Step 10: and a playbook each, for the same reason.
      await inTenantTransaction(owner, org, () =>
        owner.query("INSERT INTO company_playbook (org_id, sales_targets, updated_by) VALUES ($1, ARRAY[$2::text], 'qcheck')", [org, `Target ${org}`]),
      );
    }
    // Step 08: both companies get the SAME policies and products, embedded
    // the same way, so a search without its own company filter finds each
    // rule twice and its answer differs.
    for (const org of [ALPHA, BRAVO]) await loadCompany(owner, org, readPolicyFolder("policies/company-a"), testEmbedder);
  } finally {
    await owner.end();
  }
  app = await connect(appUrl(NAME));
  superuser = await connect(bypassUrl(NAME));
});

afterAll(async () => {
  await app?.end();
  await superuser?.end();
});

// The same query function, run both ways.
async function bothWays<T>(run: (db: Client) => Promise<T>): Promise<{ normal: T; noSafetyNet: T }> {
  const normal = await inTenantTransaction(app, ALPHA, run);
  // No company set, and the superuser skips every policy: only the query's
  // own filter stands between ALPHA and the other companies.
  const noSafetyNet = await run(superuser);
  return { normal, noSafetyNet };
}

describe("the query check", () => {
  it("really has no safety net: the superuser sees every company's orders", async () => {
    const { rows } = await superuser.query("SELECT count(DISTINCT org_id)::int AS n FROM orders");
    expect(rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it.each(QUESTIONS)("answer_business_question %s filters by company itself", async (question) => {
    const { normal, noSafetyNet } = await bothWays((db) => answerQuestion(db, ALPHA, question, { limit: 50, days: 1 }));
    expect(normal.length, "the question returns rows to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it.each([
    ["no filters", {}],
    ["a date range", { from: "2025-01-01", to: "2025-12-31" }],
    ["a customer", { customer: "a" }],
    ["a product", { product: "oil" }],
  ])("list_orders with %s filters by company itself", async (_name, filters) => {
    const { normal, noSafetyNet } = await bothWays((db) => listOrders(db, ALPHA, filters, 50));
    expect(normal.orders.length, "the page has orders to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it("list_orders' second page (after a cursor) filters by company itself", async () => {
    const first = await inTenantTransaction(app, ALPHA, (db) => listOrders(db, ALPHA, {}, 10));
    const { normal, noSafetyNet } = await bothWays((db) => listOrders(db, ALPHA, {}, 10, first.nextCursor));
    expect(normal.orders.length).toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it.each(SUMMARY_BY)("get_sales_summary by %s filters by company itself", async (by) => {
    const { normal, noSafetyNet } = await bothWays((db) => salesSummary(db, ALPHA, by, {}, 50));
    expect(normal.groups.length, "the summary has groups to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it("create_order looks up and writes only in the caller's company itself", async () => {
    // Both companies hold the same customer emails and product names, so a
    // lookup without org_id finds two of each and may pick BRAVO's row; the
    // write then fails a company-scoped foreign key or differs. Each run is
    // rolled back, so nothing stays.
    const order = { orderNumber: "QCHECK-1", orderDate: "2026-01-15", customerEmail: "buy@ayeshatraders.example", items: [{ product: "Cooking Oil 1L", quantity: 2 }, { product: "Saffron 1g", quantity: 1 }] };
    const rolledBack = async <T>(db: Client, setCompany: boolean, run: () => Promise<T>): Promise<T> => {
      await db.query("BEGIN");
      try {
        if (setCompany) await setTenant(db, ALPHA);
        return await run();
      } finally {
        await db.query("ROLLBACK");
      }
    };
    const normal = await rolledBack(app, true, () => createOrder(app, ALPHA, order));
    const noSafetyNet = await rolledBack(superuser, false, async () => {
      const result = await createOrder(superuser, ALPHA, order);
      // Every row it wrote belongs to ALPHA, and points at ALPHA's rows.
      const { rows } = await superuser.query(
        `SELECT DISTINCT o.org_id, c.org_id AS customer_org, p.org_id AS product_org
         FROM orders o JOIN customers c ON c.customer_id = o.customer_id
         JOIN order_items oi ON oi.order_id = o.order_id JOIN products p ON p.product_id = oi.product_id
         WHERE o.order_number = 'QCHECK-1'`,
      );
      expect(rows).toEqual([{ org_id: ALPHA, customer_org: ALPHA, product_org: ALPHA }]);
      return result;
    });
    expect(normal.ok).toBe(true);
    expect(noSafetyNet).toEqual(normal);
  });

  it("submit_draft's look-up of an already saved order reads the caller's company itself", async () => {
    // Both companies hold an order with the same number (same seed), so a
    // look-up without its own company filter would mix their lines.
    const { rows } = await superuser.query<{ order_number: string }>(
      "SELECT order_number FROM orders WHERE org_id = $1 AND order_number IN (SELECT order_number FROM orders WHERE org_id = $2) LIMIT 1",
      [ALPHA, BRAVO],
    );
    const number = rows[0]!.order_number;
    const { normal, noSafetyNet } = await bothWays((db) => readSavedOrder(db, ALPHA, number));
    expect(normal?.order.lines.length, "the order has lines to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it("get_company_settings reads the caller's company itself", async () => {
    const { normal, noSafetyNet } = await bothWays((db) => readSettings(db, ALPHA));
    expect(normal.currency).toBe("PKR");
    expect(noSafetyNet).toEqual(normal);
  });

  it("update_company_settings writes only the caller's company itself", async () => {
    // Run without the safety net (superuser, no company set) and rolled back:
    // only ALPHA's row may change.
    await superuser.query("BEGIN");
    try {
      const saved = await writeSettings(superuser, ALPHA, "qcheck-user", { currency: "USD" });
      expect(saved.currency).toBe("USD");
      const { rows } = await superuser.query("SELECT org_id, currency FROM company_settings WHERE org_id IN ($1, $2) ORDER BY org_id", [ALPHA, BRAVO]);
      expect(rows).toEqual([
        { org_id: ALPHA, currency: "USD" },
        { org_id: BRAVO, currency: "EUR" },
      ]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("get_company_playbook and the playbook skill read the caller's company itself", async () => {
    const { normal, noSafetyNet } = await bothWays((db) => readPlaybook(db, ALPHA));
    expect(normal?.salesTargets).toEqual([`Target ${ALPHA}`]);
    expect(noSafetyNet).toEqual(normal);
  });

  it("update_company_playbook writes only the caller's company itself", async () => {
    await superuser.query("BEGIN");
    try {
      await writePlaybook(superuser, ALPHA, "qcheck-user", { salesTargets: ["Changed"] });
      const { rows } = await superuser.query(
        "SELECT org_id, sales_targets::text[] FROM company_playbook WHERE org_id IN ($1, $2) ORDER BY org_id",
        [ALPHA, BRAVO],
      );
      expect(rows).toEqual([
        { org_id: ALPHA, sales_targets: ["Changed"] },
        { org_id: BRAVO, sales_targets: [`Target ${BRAVO}`] },
      ]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it.each([
    "What's the biggest discount I'm allowed to give?",
    "Can a customer send back opened ghee?",
    "How long do approved customers get to pay their invoice?",
  ])("search_sales_policy filters by company itself: %j", async (question) => {
    const [vector] = testEmbed([question]);
    const { normal, noSafetyNet } = await bothWays((db) => searchPolicies(db, ALPHA, vector!, TEST_EMBEDDER));
    expect(normal.passages.length, "the search returns passages to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it("add_policy_document reads and replaces only the caller's own document itself", async () => {
    // Both companies have a "discounts" document. Without the safety net
    // (superuser, no company set, rolled back), replacing ALPHA's must leave
    // BRAVO's exactly as it was.
    const { normal, noSafetyNet } = await bothWays((db) => readPolicyDocument(db, ALPHA, "discounts"));
    expect(normal?.rules.length).toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);

    const doc = parsePolicyDocument("discounts", "1. Only one rule now.\n", "Discounts");
    await superuser.query("BEGIN");
    try {
      await replacePolicyDocument(superuser, ALPHA, doc, testEmbed(["Only one rule now."]), TEST_EMBEDDER);
      const { rows } = await superuser.query(
        "SELECT org_id, count(*)::int AS rules FROM policy_passages WHERE document_id = 'discounts' AND org_id IN ($1, $2) GROUP BY org_id ORDER BY org_id",
        [ALPHA, BRAVO],
      );
      expect(rows).toEqual([
        { org_id: ALPHA, rules: 1 },
        { org_id: BRAVO, rules: 5 },
      ]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("bulk_import_orders records and updates only the caller's company itself", async () => {
    // Without the safety net, and rolled back. Both companies have an import
    // with the SAME ID, person and file, so a query that forgot its company
    // filter would find or change BRAVO's too.
    const file = { userId: "qcheck-user", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", sha256: "c".repeat(64), rows: 1, orders: 1, batches: 1 };
    const states = async () =>
      (await superuser.query("SELECT org_id, status, sent_at IS NOT NULL AS sent FROM order_imports WHERE org_id IN ($1, $2) ORDER BY org_id", [ALPHA, BRAVO])).rows;
    await superuser.query("BEGIN");
    try {
      const bravo = await recordImport(superuser, BRAVO, file);
      // BRAVO's unfinished import isn't mistaken for ALPHA's.
      const alpha = await recordImport(superuser, ALPHA, file);
      expect(alpha).toMatchObject({ isNew: true, sent: false });
      expect(await recordImport(superuser, ALPHA, file)).toEqual({ ...alpha, isNew: false });
      await superuser.query("UPDATE order_imports SET import_id = $1 WHERE org_id = $2", [bravo.importId, ALPHA]);

      await superuser.query("SAVEPOINT before_updates");
      await markSent(superuser, ALPHA, bravo.importId);
      expect(await states()).toEqual([{ org_id: ALPHA, status: "queued", sent: true }, { org_id: BRAVO, status: "queued", sent: false }]);
      await superuser.query("ROLLBACK TO before_updates");
      await markSendFailed(superuser, ALPHA, bravo.importId, "qcheck");
      expect(await states()).toEqual([{ org_id: ALPHA, status: "failed", sent: false }, { org_id: BRAVO, status: "queued", sent: false }]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("get_import_status reads only the caller's company and the caller's own imports itself", async () => {
    // No safety net, rolled back. The same import ID in both companies, and
    // a second person's import in ALPHA.
    const file = { userId: "qcheck-user", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", sha256: "d".repeat(64), rows: 2, orders: 2, batches: 1 };
    const failed = (row: number, reason: string) => ({ row, outcome: "failed" as const, orderNumber: null, reason });
    await superuser.query("BEGIN");
    try {
      const { importId } = await recordImport(superuser, BRAVO, file);
      const alpha = await recordImport(superuser, ALPHA, file);
      await superuser.query("UPDATE order_imports SET import_id = $1 WHERE org_id = $2 AND import_id = $3", [importId, ALPHA, alpha.importId]);
      await recordImport(superuser, ALPHA, { ...file, userId: "qcheck-other" });
      await recordLines(superuser, ALPHA, importId, [failed(2, "alpha reason")]);
      await recordLines(superuser, BRAVO, importId, [failed(2, "bravo reason"), failed(3, "bravo reason")]);

      for (const id of [null, importId]) {
        const found = await readProgress(superuser, ALPHA, "qcheck-user", id);
        expect(found).toMatchObject([{ import_id: importId, rows_failed: 1, rows_pending: 1 }]);
      }
      expect(await readProgress(superuser, ALPHA, "qcheck-other", importId)).toEqual([]);
      expect(await readFailedRows(superuser, ALPHA, importId)).toEqual([{ row: 2, order_number: null, reason: "alpha reason" }]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("the sales report Workflow adds up, writes and moves only the caller's company itself", async () => {
    // Step 13. Both companies have the same demo sales and a report with the
    // SAME ID, so a query that forgot its company filter would add BRAVO's
    // orders into ALPHA's figures, or write or move BRAVO's report.
    const person = { userId: "qcheck-user", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", range: calendarYear(2026) };
    const build = async (db: Client, reportId: string) => {
      expect(await markStep(db, ALPHA, reportId, "check-starter")).toBe(true);
      for (const [i, m] of monthsOf(person.range).entries()) await writeMonthLines(db, ALPHA, reportId, m, i + 1);
      const summary = await writeTotals(db, ALPHA, reportId, person.range);
      expect(await saveSummary(db, ALPHA, reportId, summary)).toBe(true);
      return summary;
    };

    // The normal way: stockroom_app, company set, rolled back.
    await app.query("BEGIN");
    let normal;
    try {
      await setTenant(app, ALPHA);
      const { reportId } = await createReport(app, ALPHA, person);
      normal = await build(app, reportId);
    } finally {
      await app.query("ROLLBACK");
    }
    expect(normal.orders, "ALPHA has 2026 orders to add up").toBeGreaterThan(0);

    // No safety net, rolled back.
    await superuser.query("BEGIN");
    try {
      const bravo = await createReport(superuser, BRAVO, person);
      // BRAVO's unfinished 2026 report isn't mistaken for ALPHA's.
      const alpha = await createReport(superuser, ALPHA, person);
      expect(alpha.isNew).toBe(true);
      await superuser.query("UPDATE sales_reports SET report_id = $1 WHERE org_id = $2", [bravo.reportId, ALPHA]);
      expect(await lockReport(superuser, ALPHA, bravo.reportId)).toMatchObject({ createdBy: "qcheck-user", status: "queued" });

      // Step 14: the size question counts only ALPHA's orders, and the yes
      // moves only ALPHA's report (BRAVO's is checked as queued below).
      expect(await askToConfirmSize(superuser, ALPHA, bravo.reportId, "check-size")).toBe(true);
      expect((await readReports(superuser, ALPHA, "qcheck-user", bravo.reportId))[0]).toMatchObject({ approx_orders: normal.orders });
      expect(await sizeConfirmed(superuser, ALPHA, bravo.reportId, "recheck-member")).toBe(true);

      expect(await build(superuser, bravo.reportId)).toEqual(normal);
      // Built, so it can't be cancelled any more. Nor is BRAVO's touched.
      expect(await cancelReport(superuser, ALPHA, bravo.reportId, "qcheck")).toBe(false);
      expect(await stopReport(superuser, ALPHA, bravo.reportId, "failed", "qcheck")).toBe(true);
      const states = (
        await superuser.query(
          `SELECT r.org_id, r.status, (SELECT count(*)::int FROM sales_report_lines l WHERE l.org_id = r.org_id AND l.report_id = r.report_id) AS lines
           FROM sales_reports r WHERE r.report_id = $1 ORDER BY r.org_id`,
          [bravo.reportId],
        )
      ).rows;
      expect(states).toEqual([
        { org_id: ALPHA, status: "failed", lines: expect.any(Number) },
        { org_id: BRAVO, status: "queued", lines: 0 },
      ]);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("open_order_form filters by company itself", async () => {
    const { normal, noSafetyNet } = await bothWays((db) => orderFormChoices(db, ALPHA));
    expect(normal.customers.length + normal.products.length, "the form lists rows to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it("find_products filters by company itself", async () => {
    const [vector] = testEmbed(["oil for frying"]);
    const { normal, noSafetyNet } = await bothWays((db) => findProducts(db, ALPHA, vector!, TEST_EMBEDDER, 10));
    expect(normal.products.length, "the search returns products to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });

  it.each(COMPARISONS)("compare_designs %s filters by company itself", async (comparison) => {
    const { normal, noSafetyNet } = await bothWays((db) => compareDesigns(db, ALPHA, comparison));
    expect(normal.flat.length + normal.normalized.length, "the comparison returns rows to compare").toBeGreaterThan(0);
    expect(noSafetyNet).toEqual(normal);
  });
});
