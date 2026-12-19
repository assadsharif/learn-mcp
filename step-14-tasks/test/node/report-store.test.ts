// The sales report tables (migrations 013 and 014, src/report-store.ts), run as the
// connector role stockroom_app, exactly as the generate_sales_report Workflow
// runs them. The point of most tests here: every write is safe to REPEAT,
// because Cloudflare may run a Workflow step more than once.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import { type MonthRange, calendarYear, monthsOf } from "../../src/report-range.ts";
import {
  askToConfirmSize,
  cancelReport,
  createReport,
  lockReport,
  markStep,
  readReports,
  saveSummary,
  sizeConfirmed,
  stopReport,
  writeMonthLines,
  writeTotals,
} from "../../src/report-store.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step14_reports_${process.pid}_test`;
const ALPHA = "org_reports_alpha01";
const BRAVO = "org_reports_bravo01";
// The demo sales run from December 2025 to September 2026.
const YEAR = 2026;
const person = (year = YEAR, range: MonthRange = calendarYear(year)) => ({ userId: "report-user", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", range });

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
  for (const [i, m] of monthsOf(calendarYear(year)).entries()) out.push(await as(org, (db) => writeMonthLines(db, org, reportId, m, i + 1)));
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
    expect(await as(ALPHA, (db) => lockReport(db, ALPHA, reportId))).toMatchObject({ createdBy: "report-user", range: calendarYear(2031), status: "queued" });
    expect(await as(BRAVO, (db) => lockReport(db, BRAVO, reportId))).toBeNull();
  });
});

describe("a month step (one page of the year)", () => {
  it("adds up the month the same way Postgres does on its own", async () => {
    const reportId = await running(ALPHA, YEAR);
    const march = await as(ALPHA, (db) => writeMonthLines(db, ALPHA, reportId, "2026-03", 3));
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
    expect(march).toMatchObject({ month: "2026-03", ...truth });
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
    expect(await as(ALPHA, (db) => writeMonthLines(db, ALPHA, reportId, "2001-06", 6))).toEqual({ month: "2001-06", revenue: "0.00", orders: 0, units: 0 });
  });
});

describe("year totals and saving", () => {
  it("are idempotent: the same lines and the same summary the second time", async () => {
    const reportId = await running(BRAVO, YEAR);
    const months = await allMonths(BRAVO, reportId);
    const first = await as(BRAVO, (db) => writeTotals(db, BRAVO, reportId, calendarYear(YEAR)));
    const lines = await linesOf(BRAVO, reportId);
    const second = await as(BRAVO, (db) => writeTotals(db, BRAVO, reportId, calendarYear(YEAR)));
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
    expect(await as(ALPHA, (db) => markStep(db, ALPHA, reportId, "month-2032-01"))).toBe(false);
    expect(await statusOf(ALPHA, reportId)).toEqual({ status: "refused", current_step: "check-starter", reason: "Not a member any more." });
  });

  it("a company can't stop or move another company's report", async () => {
    const reportId = await running(ALPHA, 2033);
    expect(await as(BRAVO, (db) => stopReport(db, BRAVO, reportId, "failed", "x"))).toBe(false);
    expect(await as(BRAVO, (db) => markStep(db, BRAVO, reportId, "month-2032-01"))).toBe(false);
    expect(await statusOf(ALPHA, reportId)).toMatchObject({ status: "running" });
  });

  it("the database refuses a stopped report without a reason", async () => {
    const reportId = await running(ALPHA, 2034);
    await expect(as(ALPHA, (db) => db.query("UPDATE sales_reports SET status = 'failed' WHERE org_id = $1 AND report_id = $2", [ALPHA, reportId]))).rejects.toThrow(
      /sales_reports_stopped_has_reason/,
    );
  });
});

describe("a range of months (step 14)", () => {
  const LONG: MonthRange = { from: "2025-04", to: "2026-09" }; // 18 months
  const start = (range: MonthRange, org = ALPHA) => as(org, (db) => createReport(db, org, person(YEAR, range)));
  const read = (reportId: string, org = ALPHA) => as(org, async (db) => (await readReports(db, org, "report-user", reportId))[0]!);

  it("stores the range, and calls it a year only when it is one", async () => {
    expect(await read((await start(LONG)).reportId)).toMatchObject({ year: null, from_month: "2025-04", to_month: "2026-09" });
    expect(await read((await start(calendarYear(2035))).reportId)).toMatchObject({ year: 2035, from_month: "2035-01", to_month: "2035-12" });
  });

  it("one unfinished report per range: the same months again return it, other months don't", async () => {
    const range = { from: "2026-02", to: "2026-03" };
    const first = await start(range);
    expect(await start(range)).toMatchObject({ reportId: first.reportId, isNew: false });
    expect(await start({ from: "2026-02", to: "2026-04" })).toMatchObject({ isNew: true });
    // Still one while it waits for its size to be confirmed.
    await as(ALPHA, (db) => askToConfirmSize(db, ALPHA, first.reportId, "check-size"));
    expect(await start(range)).toMatchObject({ reportId: first.reportId, isNew: false, status: "awaiting_size_confirmation" });
  });

  it("18 months add up to the same totals as Postgres gives on its own, in order", async () => {
    const range = { from: "2025-05", to: "2026-10" };
    const { reportId } = await start(range);
    await as(ALPHA, (db) => markStep(db, ALPHA, reportId, "check-starter"));
    for (const [i, m] of monthsOf(range).entries()) await as(ALPHA, (db) => writeMonthLines(db, ALPHA, reportId, m, i + 1));
    const summary = await as(ALPHA, (db) => writeTotals(db, ALPHA, reportId, range));
    const truth = await as(ALPHA, async (db) =>
      (
        await db.query(
          `SELECT sum(i.quantity * i.unit_price)::numeric(14,2)::text AS revenue, count(DISTINCT o.order_id)::int AS orders
           FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
           WHERE o.org_id = $1 AND o.order_date >= '2025-05-01' AND o.order_date < '2026-11-01'`,
          [ALPHA],
        )
      ).rows[0],
    );
    expect(summary).toMatchObject({ year: null, ...truth });
    expect(summary.months.map((m) => m.year_month)).toEqual(monthsOf(range));
  });

  it("the size question counts the orders, and every move is safe to repeat", async () => {
    const { reportId } = await start({ from: "2025-06", to: "2026-09" });
    const ask = () => as(ALPHA, (db) => askToConfirmSize(db, ALPHA, reportId, "check-size"));
    expect([await ask(), await ask()]).toEqual([true, true]);
    const waiting = await read(reportId);
    expect(waiting.status).toBe("awaiting_size_confirmation");
    expect(waiting.approx_orders).toBeGreaterThan(0);
    // It can't skip the question.
    expect(await as(ALPHA, (db) => markStep(db, ALPHA, reportId, "month-2025-06"))).toBe(false);
    const yes = () => as(ALPHA, (db) => sizeConfirmed(db, ALPHA, reportId, "recheck-member"));
    expect([await yes(), await yes()]).toEqual([true, true]);
    expect((await read(reportId)).status).toBe("running");
  });

  it("a cancelled report stays cancelled, and another company can't cancel it", async () => {
    const { reportId } = await start({ from: "2025-07", to: "2026-09" });
    expect(await as(BRAVO, (db) => cancelReport(db, BRAVO, reportId, "x"))).toBe(false);
    expect(await as(ALPHA, (db) => cancelReport(db, ALPHA, reportId, "First."))).toBe(true);
    expect(await as(ALPHA, (db) => cancelReport(db, ALPHA, reportId, "Second."))).toBe(false);
    expect(await as(ALPHA, (db) => sizeConfirmed(db, ALPHA, reportId, "recheck-member"))).toBe(false);
    expect(await statusOf(ALPHA, reportId)).toMatchObject({ status: "cancelled", reason: "First." });
  });

  it("the database itself refuses more than 24 months, a backwards range, and a wrong year label", async () => {
    await expect(start({ from: "2024-01", to: "2026-01" })).rejects.toThrow(/sales_reports_range/);
    await expect(start({ from: "2026-05", to: "2026-04" })).rejects.toThrow(/sales_reports_range/);
    const { reportId } = await start({ from: "2024-01", to: "2025-12" });
    await expect(as(ALPHA, (db) => db.query("UPDATE sales_reports SET year = 2024 WHERE org_id = $1 AND report_id = $2", [ALPHA, reportId]))).rejects.toThrow(
      /sales_reports_year_is_range/,
    );
  });
});
