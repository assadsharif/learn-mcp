// The sales report tables (migration 013, src/report-store.ts), run as the
// connector role stockroom_app, exactly as the generate_sales_report Workflow
// runs them. The point of most tests here: every write is safe to REPEAT,
// because Cloudflare may run a Workflow step more than once.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import {
  MONTHS,
  type Month,
  createReport,
  lockReport,
  markStep,
  saveSummary,
  stopReport,
  writeMonthLines,
  writeYearTotals,
} from "../../src/report-store.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step14_reports_${process.pid}_test`;
const ALPHA = "org_reports_alpha01";
const BRAVO = "org_reports_bravo01";
// The demo sales run from December 2025 to September 2026.
const YEAR = 2026;
const person = (year = YEAR) => ({ userId: "report-user", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", year });

let app: Client;
let owner: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  await seedCompany(owner, ALPHA);
  await seedCompany(owner, BRAVO);
  app = await connect(appUrl(NAME));
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
});

const as = <T>(org: string, fn: (db: Client) => Promise<T>) => inTenantTransaction(app, org, fn);

// Every line of a report, in a fixed order, to compare before and after.
const linesOf = (org: string, reportId: string) =>
  as(org, async (db) =>
    (
      await db.query(
        `SELECT section, period, item_key, label, revenue::text AS revenue, orders, units FROM sales_report_lines
         WHERE org_id = $1 AND report_id = $2 ORDER BY section, period, item_key`,
        [org, reportId],
      )
    ).rows,
  );
const statusOf = (org: string, reportId: string) =>
  as(org, async (db) => (await db.query("SELECT status, current_step, reason FROM sales_reports WHERE org_id = $1 AND report_id = $2", [org, reportId])).rows[0]);

// A new report, already marked running, as the check-starter step leaves it.
async function running(org = ALPHA, year = YEAR): Promise<string> {
  const { reportId } = await as(org, (db) => createReport(db, org, person(year)));
  await as(org, (db) => markStep(db, org, reportId, "check-starter"));
  return reportId;
}

async function allMonths(org: string, reportId: string, year = YEAR) {
  const out = [];
  for (const m of MONTHS) out.push(await as(org, (db) => writeMonthLines(db, org, reportId, year, m)));
  return out;
}

describe("creating a report", () => {
  it("one unfinished report per company and year: a second start returns the first", async () => {
    const first = await as(ALPHA, (db) => createReport(db, ALPHA, person(2030)));
    expect(first).toMatchObject({ status: "queued", isNew: true });
    expect(await as(ALPHA, (db) => createReport(db, ALPHA, { ...person(2030), userId: "someone-else" }))).toEqual({ ...first, isNew: false });
    // Another company's 2030 report is its own.
    expect(await as(BRAVO, (db) => createReport(db, BRAVO, person(2030)))).toMatchObject({ isNew: true });
    // Once the first has finished, the year can be reported again.
    await as(ALPHA, (db) => stopReport(db, ALPHA, first.reportId, "failed", "test"));
    expect(await as(ALPHA, (db) => createReport(db, ALPHA, person(2030)))).toMatchObject({ isNew: true });
  });

  it("another company's report can't be found by its ID", async () => {
    const { reportId } = await as(ALPHA, (db) => createReport(db, ALPHA, person(2031)));
    expect(await as(ALPHA, (db) => lockReport(db, ALPHA, reportId))).toMatchObject({ createdBy: "report-user", year: 2031, status: "queued" });
    expect(await as(BRAVO, (db) => lockReport(db, BRAVO, reportId))).toBeNull();
  });
});

describe("a month step (one page of the year)", () => {
  it("adds up the month the same way Postgres does on its own", async () => {
    const reportId = await running(ALPHA, YEAR);
    const march = await as(ALPHA, (db) => writeMonthLines(db, ALPHA, reportId, YEAR, 3));
    const truth = await as(ALPHA, async (db) =>
      (
        await db.query(
          `SELECT coalesce(sum(i.quantity * i.unit_price), 0)::numeric(14,2)::text AS revenue, count(DISTINCT o.order_id)::int AS orders
           FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
           WHERE o.org_id = $1 AND o.order_date >= '2026-03-01' AND o.order_date < '2026-04-01'`,
          [ALPHA],
        )
      ).rows[0],
    );
    expect(march).toMatchObject({ month: 3, ...truth });
    expect(march.orders).toBeGreaterThan(0);
  });

  it("is idempotent: running it twice leaves exactly the same lines", async () => {
    const reportId = await running(ALPHA, 2025);
    const once = await allMonths(ALPHA, reportId, 2025);
    const linesOnce = await linesOf(ALPHA, reportId);
    const twice = await allMonths(ALPHA, reportId, 2025);
    expect(twice).toEqual(once);
    expect(await linesOf(ALPHA, reportId)).toEqual(linesOnce);
  });

  it("gives a month with no orders a line of zeros", async () => {
    const reportId = await running(ALPHA, 2001);
    expect(await as(ALPHA, (db) => writeMonthLines(db, ALPHA, reportId, 2001, 6 as Month))).toEqual({ month: 6, revenue: "0.00", orders: 0, units: 0 });
  });
});

describe("year totals and saving", () => {
  it("are idempotent: the same lines and the same summary the second time", async () => {
    const reportId = await running(BRAVO, YEAR);
    const months = await allMonths(BRAVO, reportId);
    const first = await as(BRAVO, (db) => writeYearTotals(db, BRAVO, reportId, YEAR));
    const lines = await linesOf(BRAVO, reportId);
    const second = await as(BRAVO, (db) => writeYearTotals(db, BRAVO, reportId, YEAR));
    expect(second).toEqual(first);
    expect(await linesOf(BRAVO, reportId)).toEqual(lines);

    // The year is the sum of its months, and the top lists are sorted.
    expect(first.orders).toBe(months.reduce((n, m) => n + m.orders, 0));
    expect(first.months.map((m) => m.revenue)).toEqual(months.map((m) => m.revenue));
    const revenues = first.topProducts.map((p) => Number(p.revenue));
    expect(revenues).toEqual([...revenues].sort((a, b) => b - a));
    expect(first.topProducts.length).toBeGreaterThan(0);

    expect(await as(BRAVO, (db) => saveSummary(db, BRAVO, reportId, first))).toBe(true);
    // Saving again (a repeated save-report step) is accepted and changes nothing.
    expect(await as(BRAVO, (db) => saveSummary(db, BRAVO, reportId, first))).toBe(true);
    expect(await statusOf(BRAVO, reportId)).toEqual({ status: "waiting_approval", current_step: "save-report", reason: null });
  });
});

describe("guarded status changes", () => {
  it("a stopped report can't be moved on, and stopping it again changes nothing", async () => {
    const reportId = await running(ALPHA, 2032);
    expect(await as(ALPHA, (db) => stopReport(db, ALPHA, reportId, "refused", "Not a member any more."))).toBe(true);
    expect(await as(ALPHA, (db) => stopReport(db, ALPHA, reportId, "failed", "Something else."))).toBe(false);
    expect(await as(ALPHA, (db) => markStep(db, ALPHA, reportId, "month-01"))).toBe(false);
    expect(await statusOf(ALPHA, reportId)).toEqual({ status: "refused", current_step: "check-starter", reason: "Not a member any more." });
  });

  it("a company can't stop or move another company's report", async () => {
    const reportId = await running(ALPHA, 2033);
    expect(await as(BRAVO, (db) => stopReport(db, BRAVO, reportId, "failed", "x"))).toBe(false);
    expect(await as(BRAVO, (db) => markStep(db, BRAVO, reportId, "month-01"))).toBe(false);
    expect(await statusOf(ALPHA, reportId)).toMatchObject({ status: "running" });
  });

  it("the database refuses a stopped report without a reason", async () => {
    const reportId = await running(ALPHA, 2034);
    await expect(as(ALPHA, (db) => db.query("UPDATE sales_reports SET status = 'failed' WHERE org_id = $1 AND report_id = $2", [ALPHA, reportId]))).rejects.toThrow(
      /sales_reports_stopped_has_reason/,
    );
  });
});
