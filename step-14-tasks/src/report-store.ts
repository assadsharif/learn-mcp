// The sales_reports and sales_report_lines tables (migrations 013 and 014):
// recording a report, adding it up one month at a time, and moving it along.
// Every function runs INSIDE a transaction the caller opened with the company
// set (forTenant in a tool, forEnvelope in the Workflow), and filters by
// company itself as well (test/node/query-check.test.ts checks that).
//
// WHY EVERY WRITE HERE IS SAFE TO REPEAT. A Workflow step can run more than
// once: Cloudflare retries a step that threw, and a step whose result wasn't
// saved before a crash runs again. So:
//   - figures are UPSERTS on the line's key (company, report, section,
//     period, item): a second run writes the same key with the same sums;
//   - status changes are GUARDED UPDATES (`WHERE status IN (...)`): a second
//     run finds the report already moved on and changes nothing;
//   - the sums are done by Postgres (GROUP BY), not in JavaScript. A step on
//     the Workers Free plan gets only 10 ms of CPU, and waiting for the
//     database doesn't count against it.
//
// No Workers-only imports, so the Node tests use this very code.
import type { Client } from "pg";
import { z } from "zod";
import { MAX_REPORT_MONTHS, type MonthRange, yearOf } from "./report-range.ts";

export const REPORT_STATUSES = [
  "queued",
  "awaiting_size_confirmation", // step 14: a big report, waiting for its starter's yes
  "running",
  "waiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled", // step 14
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
// The statuses the Workflow may still work on.
const UNFINISHED = ["queued", "awaiting_size_confirmation", "running", "waiting_approval"] as const;
// The statuses before the figures are ready: what tasks/cancel may still stop.
const NOT_BUILT = ["queued", "awaiting_size_confirmation", "running"] as const;
export type StopStatus = "refused" | "expired" | "failed" | "cancelled";

// How many top products and customers the summary keeps.
export const TOP = 5;

// What the year-totals step returns and save-report stores as JSON. Money is
// text ("1234.50"), as Postgres gives it, so no rupee is lost to a float.
export const ReportSummarySchema = z.object({
  // The calendar year, or null when the report covers another range.
  year: z.number().int().nullable(),
  revenue: z.string(),
  orders: z.number().int(),
  units: z.number().int(),
  months: z
    .array(
      z.object({
        // The month of the year, 1 to 12.
        month: z.number().int().min(1).max(12),
        // "2026-03". Absent in reports made in step 13, which cover one year.
        year_month: z.string().optional(),
        revenue: z.string(),
        orders: z.number().int(),
      }),
    )
    .min(1)
    .max(MAX_REPORT_MONTHS),
  topProducts: z.array(z.object({ name: z.string(), revenue: z.string(), units: z.number().int() })).max(TOP),
  topCustomers: z.array(z.object({ name: z.string(), revenue: z.string(), orders: z.number().int() })).max(TOP),
});
export type ReportSummary = z.infer<typeof ReportSummarySchema>;

// The run's ID is the report's ID with a prefix, so the report row in Neon is
// the map from company to run. IDs are random: nobody can guess another
// company's run. From step 14 it is the task's ID too.
export const runIdOf = (reportId: string): string => `rpt-${reportId}`;
// Back again, or null when the text isn't one of our IDs.
export function reportIdOf(runId: string): string | null {
  const id = z.uuid().safeParse(runId.replace(/^rpt-/, ""));
  return id.success && runId === runIdOf(id.data) ? id.data : null;
}

export interface NewReport {
  userId: string;
  requestId: string;
  range: MonthRange;
}

export interface RecordedReport {
  reportId: string;
  status: ReportStatus;
  isNew: boolean;
  // Who started it: the caller for a new report, maybe a colleague otherwise.
  createdBy: string;
}

// "2026-03" as the date Postgres stores, the 1st of the month.
const firstDay = (month: string) => `${month}-01`;

// Adds a report as `queued`, or returns the company's unfinished report for
// the same months. The unique index decides, so two start calls at once still
// make one report.
export async function createReport(db: Client, orgId: string, r: NewReport): Promise<RecordedReport> {
  const reportId = crypto.randomUUID();
  const added = await db.query(
    `INSERT INTO sales_reports (org_id, report_id, year, from_month, to_month, created_by, request_id, status)
     VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, 'queued')
     ON CONFLICT (org_id, from_month, to_month)
       WHERE status IN ('queued', 'awaiting_size_confirmation', 'running', 'waiting_approval') DO NOTHING`,
    [orgId, reportId, yearOf(r.range), firstDay(r.range.from), firstDay(r.range.to), r.userId, r.requestId],
  );
  if (added.rowCount === 1) return { reportId, status: "queued", isNew: true, createdBy: r.userId };

  const { rows } = await db.query<{ report_id: string; status: ReportStatus; created_by: string }>(
    `SELECT report_id, status, created_by FROM sales_reports
     WHERE org_id = $1 AND from_month = $2::date AND to_month = $3::date
       AND status IN ('queued', 'awaiting_size_confirmation', 'running', 'waiting_approval')`,
    [orgId, firstDay(r.range.from), firstDay(r.range.to)],
  );
  const existing = rows[0];
  // It finished between the two queries. Starting again makes a new report.
  if (!existing) throw new Error("The earlier report for these months finished just now.");
  return { reportId: existing.report_id, status: existing.status, isNew: false, createdBy: existing.created_by };
}

// The report a Workflow run was started for, locked for this transaction, so
// two copies of a step can't move it at the same time. Null when this company
// has no such report: the guard between companies.
export async function lockReport(db: Client, orgId: string, reportId: string): Promise<{ createdBy: string; range: MonthRange; status: ReportStatus } | null> {
  const { rows } = await db.query<{ created_by: string; from_month: string; to_month: string; status: ReportStatus }>(
    `SELECT created_by, to_char(from_month, 'YYYY-MM') AS from_month, to_char(to_month, 'YYYY-MM') AS to_month, status
     FROM sales_reports WHERE org_id = $1 AND report_id = $2 FOR UPDATE`,
    [orgId, reportId],
  );
  const r = rows[0];
  return r ? { createdBy: r.created_by, range: { from: r.from_month, to: r.to_month }, status: r.status } : null;
}

// Records that the Workflow has reached `step`. False when the report isn't
// queued or running any more (stopped, or already further along): the caller
// then does nothing.
export async function markStep(db: Client, orgId: string, reportId: string, step: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET status = 'running', current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status IN ('queued', 'running')`,
    [orgId, reportId, step],
  );
  return rowCount === 1;
}

// Ends an unfinished report with a reason the user can read. Repeating it
// changes nothing: the report is no longer unfinished.
export async function stopReport(db: Client, orgId: string, reportId: string, status: StopStatus, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET status = $3, reason = $4, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = ANY($5::text[])`,
    [orgId, reportId, status, reason.slice(0, 500), UNFINISHED],
  );
  return rowCount === 1;
}

// Step 14: a report of more than 12 months stops here until its starter says
// yes. Saves about how many orders it covers, for the question. Accepted again
// when it is already waiting, so a repeated step changes nothing.
export async function askToConfirmSize(db: Client, orgId: string, reportId: string, step: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports r
     SET status = 'awaiting_size_confirmation', current_step = $3, updated_at = now(),
         approx_orders = (SELECT count(*) FROM orders o
                          WHERE o.org_id = $1 AND o.order_date >= r.from_month AND o.order_date < r.to_month + interval '1 month')
     WHERE r.org_id = $1 AND r.report_id = $2 AND r.status IN ('queued', 'running', 'awaiting_size_confirmation')`,
    [orgId, reportId, step],
  );
  return rowCount === 1;
}

// The starter said yes: back to running. Accepted again when it is already
// running (a repeated step).
export async function sizeConfirmed(db: Client, orgId: string, reportId: string, step: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET status = 'running', current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status IN ('awaiting_size_confirmation', 'running')`,
    [orgId, reportId, step],
  );
  return rowCount === 1;
}

// Cancels a report whose figures aren't ready yet. One that is built,
// published or already stopped is left as it is.
export async function cancelReport(db: Client, orgId: string, reportId: string, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET status = 'cancelled', reason = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = ANY($4::text[])`,
    [orgId, reportId, reason.slice(0, 500), NOT_BUILT],
  );
  return rowCount === 1;
}

const LINE_UPSERT = `ON CONFLICT (org_id, report_id, section, period, item_key) DO UPDATE
  SET label = EXCLUDED.label, revenue = EXCLUDED.revenue, orders = EXCLUDED.orders, units = EXCLUDED.units`;

// One "page" of the report: adds up one month's orders ("2026-03") by month,
// product and customer, and saves the lines. `period` is the month's place in
// the report, from 1. Returns the month's totals.
export async function writeMonthLines(
  db: Client,
  orgId: string,
  reportId: string,
  month: string,
  period: number,
): Promise<{ month: string; revenue: string; orders: number; units: number }> {
  const first = firstDay(month);
  // The month's orders: on or after the 1st, before the 1st of next month.
  const inMonth = "o.org_id = $1 AND o.order_date >= $3::date AND o.order_date < ($3::date + interval '1 month')";

  // Without GROUP BY, an aggregate always gives one row, so a month with no
  // orders still gets its line (all zeros).
  const total = await db.query<{ revenue: string; orders: number; units: number }>(
    `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
     SELECT $1, $2, 'month', $4, 'total', $5,
            coalesce(sum(i.quantity * i.unit_price), 0), count(DISTINCT o.order_id), coalesce(sum(i.quantity), 0)
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE ${inMonth}
     ${LINE_UPSERT}
     RETURNING revenue::text AS revenue, orders, units`,
    [orgId, reportId, first, period, month],
  );
  await db.query(
    `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
     SELECT $1, $2, 'product', $4, p.product_id::text, p.name,
            sum(i.quantity * i.unit_price), count(DISTINCT o.order_id), sum(i.quantity)
     FROM orders o
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE ${inMonth}
     GROUP BY p.product_id, p.name
     ${LINE_UPSERT}`,
    [orgId, reportId, first, period],
  );
  await db.query(
    `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
     SELECT $1, $2, 'customer', $4, c.customer_id::text, c.name,
            sum(i.quantity * i.unit_price), count(DISTINCT o.order_id), sum(i.quantity)
     FROM orders o
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     WHERE ${inMonth}
     GROUP BY c.customer_id, c.name
     ${LINE_UPSERT}`,
    [orgId, reportId, first, period],
  );
  const t = total.rows[0]!;
  return { month, revenue: t.revenue, orders: t.orders, units: t.units };
}

// Adds the months' product and customer lines into whole-report lines
// (period 0), then reads the summary back. Upserts again, so a second run
// gives the same lines and the same summary.
export async function writeTotals(db: Client, orgId: string, reportId: string, range: MonthRange): Promise<ReportSummary> {
  await db.query(
    `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
     SELECT org_id, report_id, section, 0, item_key, max(label), sum(revenue), sum(orders), sum(units)
     FROM sales_report_lines
     WHERE org_id = $1 AND report_id = $2 AND section IN ('product', 'customer') AND period > 0
     GROUP BY org_id, report_id, section, item_key
     ${LINE_UPSERT}`,
    [orgId, reportId],
  );
  const months = (
    await db.query<{ label: string; revenue: string; orders: number; units: number }>(
      `SELECT label, revenue::text AS revenue, orders, units FROM sales_report_lines
       WHERE org_id = $1 AND report_id = $2 AND section = 'month' ORDER BY period`,
      [orgId, reportId],
    )
  ).rows;
  const whole = (
    await db.query<{ revenue: string }>(
      `SELECT coalesce(sum(revenue), 0)::text AS revenue FROM sales_report_lines
       WHERE org_id = $1 AND report_id = $2 AND section = 'month'`,
      [orgId, reportId],
    )
  ).rows[0]!;
  // Highest revenue first; ties by name, then key, so the order never changes.
  // The table name matters: a bare `revenue` would mean the text column above,
  // and as text "72150.00" sorts above "233600.00".
  const top = (section: "product" | "customer") =>
    db.query<{ label: string; revenue: string; orders: number; units: number }>(
      `SELECT label, revenue::text AS revenue, orders, units FROM sales_report_lines
       WHERE org_id = $1 AND report_id = $2 AND section = $3 AND period = 0
       ORDER BY sales_report_lines.revenue DESC, label, item_key LIMIT ${TOP}`,
      [orgId, reportId, section],
    );
  const products = (await top("product")).rows;
  const customers = (await top("customer")).rows;
  return ReportSummarySchema.parse({
    year: yearOf(range),
    revenue: whole.revenue,
    orders: months.reduce((n, m) => n + m.orders, 0),
    units: months.reduce((n, m) => n + m.units, 0),
    months: months.map((m) => ({ month: Number(m.label.slice(5, 7)), year_month: m.label, revenue: m.revenue, orders: m.orders })),
    topProducts: products.map((p) => ({ name: p.label, revenue: p.revenue, units: p.units })),
    topCustomers: customers.map((c) => ({ name: c.label, revenue: c.revenue, orders: c.orders })),
  });
}

// Saves the summary and moves the report to `waiting_approval`. Also accepted
// when it is already there, so a second run writes the same summary again.
export async function saveSummary(db: Client, orgId: string, reportId: string, summary: ReportSummary): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports SET summary = $3::jsonb, status = 'waiting_approval', current_step = 'save-report', updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'waiting_approval')`,
    [orgId, reportId, JSON.stringify(ReportSummarySchema.parse(summary))],
  );
  return rowCount === 1;
}

// --- Reading reports back (get_report_status, step 13 instruction 4) --------

// How many reports get_report_status lists when no ID is given.
export const RECENT_REPORTS = 5;

export const ReportViewSchema = z.object({
  report_id: z.string(),
  // The calendar year, or null when the report covers another range.
  year: z.number().int().nullable(),
  from_month: z.string(),
  to_month: z.string(),
  status: z.enum(REPORT_STATUSES),
  current_step: z.string().nullable(),
  // Why it was refused, expired, failed or cancelled.
  reason: z.string().nullable(),
  started_by_you: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ReportView = z.infer<typeof ReportViewSchema>;

export interface StoredReport extends ReportView {
  summary: ReportSummary | null;
  // About how many orders a big report covers, once the Workflow has counted.
  approx_orders: number | null;
}

// One report of the caller's company by ID, or the newest few. Any member of
// the company may see its reports (they are the company's sales, which every
// member already sees through get_sales_summary). Another company's report,
// like one that doesn't exist, is simply not found.
export async function readReports(db: Client, orgId: string, userId: string, reportId: string | null): Promise<StoredReport[]> {
  const { rows } = await db.query<{
    report_id: string;
    year: number | null;
    from_month: string;
    to_month: string;
    approx_orders: number | null;
    status: ReportStatus;
    current_step: string | null;
    reason: string | null;
    created_by: string;
    created_at: string;
    updated_at: string;
    summary: unknown;
  }>(
    `SELECT report_id, year, to_char(from_month, 'YYYY-MM') AS from_month, to_char(to_month, 'YYYY-MM') AS to_month,
            approx_orders, status, current_step, reason, created_by,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at,
            summary
     FROM sales_reports
     WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid)
     ORDER BY created_at DESC, report_id
     LIMIT ${RECENT_REPORTS}`,
    [orgId, reportId],
  );
  return rows.map((r) => {
    const summary = ReportSummarySchema.safeParse(r.summary);
    return {
      report_id: r.report_id,
      year: r.year,
      from_month: r.from_month,
      to_month: r.to_month,
      status: r.status,
      current_step: r.current_step,
      reason: r.reason,
      started_by_you: r.created_by === userId,
      created_at: r.created_at,
      updated_at: r.updated_at,
      summary: summary.success ? summary.data : null,
      approx_orders: r.approx_orders,
    };
  });
}

// Publishes an approved report. Only a report still waiting for approval is
// published, so a repeated publish step finds it already published and
// changes nothing.
export async function publishReport(db: Client, orgId: string, reportId: string, approverId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sales_reports
     SET status = 'published', approved_by = $3, approved_at = now(), published_at = now(), current_step = 'publish', updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'waiting_approval'`,
    [orgId, reportId, approverId],
  );
  return rowCount === 1;
}
