// The TaskStatus widget's thinking, kept out of React so it is easy to test
// (test/node/widget-task-status.test.ts):
//   readToolResult  which report did this tool result name, if any?
//   readReply       the answer to one get_report_status check
//   progressOf      how far the Workflow has got ("Month 4 of 18")
//   watchReport     ask again every 5 seconds, and know when to stop
//
// The widget follows ONLY the report whose ID the tool result gave it. With
// no ID it asks the server nothing: guessing from the company's newest
// reports could show a colleague's report as the user's own.

import { calendarYear, countMonths, monthText, monthsOf, rangeText, type MonthRange } from "../../src/report-range.ts";

const STATUSES = ["queued", "awaiting_size_confirmation", "running", "waiting_approval", "published", "refused", "expired", "failed", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

// The heading for each status, written for the user (the server's
// STATUS_WORDS name tools, for the model).
export const STATUS_TITLES: Record<Status, string> = {
  queued: "Starting the report",
  awaiting_size_confirmation: "Waiting for your answer",
  running: "Building the report",
  waiting_approval: "Report ready, waiting for an admin's approval",
  published: "Report approved and published",
  refused: "Report refused",
  expired: "Report expired",
  failed: "Report failed",
  cancelled: "Report cancelled",
};

// Nothing more will change while the user watches: built, or stopped.
// (Approval can take an admin days, so the widget doesn't wait for it.)
export const isFinished = (s: Status): boolean => s !== "queued" && s !== "running" && s !== "awaiting_size_confirmation";

export interface Summary {
  revenue: number;
  orders: number;
  units: number;
  months: { label: string; revenue: number; orders: number }[];
  topProducts: { name: string; revenue: number; units: number }[];
  topCustomers: { name: string; revenue: number; orders: number }[];
}

export interface Report {
  reportId: string;
  /** The MCP task ID, which is also the Workflow run's ID. */
  taskId: string;
  range: MonthRange;
  status: Status;
  step: string | null;
  reason: string | null;
  summary: Summary | null;
}

export type Shown =
  // `partial`: start_sales_report's short answer, so ask for the rest at once.
  | { kind: "report"; report: Report; partial: boolean }
  | { kind: "list"; reports: Report[] }
  // No ID yet, e.g. an app that follows the job as a task.
  | { kind: "starting" }
  | { kind: "unreadable" };

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isMonth = (v: unknown): v is string => isString(v) && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const isId = (v: unknown): v is string => isString(v) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
// Money arrives as text ("1234.50"); it becomes a number only to be shown.
const money = (v: unknown): number => (isString(v) && v.trim() !== "" ? Number(v) : Number.NaN);

// Each row through `read`; null if anything in the list is not as expected.
function readAll<T>(list: unknown, read: (row: Fields) => T | null): T[] | null {
  if (!Array.isArray(list)) return null;
  const rows = list.map((row) => (isFields(row) ? read(row) : null));
  return rows.some((r) => r === null) ? null : (rows as T[]);
}

function readSummary(v: unknown, range: MonthRange): Summary | null {
  if (!isFields(v) || !isCount(v.orders) || !isCount(v.units) || !Number.isFinite(money(v.revenue))) return null;
  const top = (list: unknown, count: "units" | "orders") =>
    readAll(list, (r) => {
      const n = r[count];
      return isString(r.name) && isCount(n) && Number.isFinite(money(r.revenue)) ? { name: r.name, revenue: money(r.revenue), n } : null;
    });
  const months = readAll(v.months, (m) => {
    if (!isCount(m.month) || !isCount(m.orders) || !Number.isFinite(money(m.revenue))) return null;
    // Step 13's reports have no year_month: they cover one calendar year.
    const month = isMonth(m.year_month) ? m.year_month : `${range.from.slice(0, 4)}-${String(m.month).padStart(2, "0")}`;
    return isMonth(month) ? { label: monthText(month), revenue: money(m.revenue), orders: m.orders } : null;
  });
  const products = top(v.topProducts, "units");
  const customers = top(v.topCustomers, "orders");
  if (!months || !products || !customers) return null;
  return {
    revenue: money(v.revenue),
    orders: v.orders,
    units: v.units,
    months,
    topProducts: products.map(({ n, ...r }) => ({ ...r, units: n })),
    topCustomers: customers.map(({ n, ...r }) => ({ ...r, orders: n })),
  };
}

function readReport(v: Fields): Report | null {
  const status = STATUSES.find((s) => s === v.status);
  if (!isId(v.report_id) || !isString(v.run_id) || !status) return null;
  // start_sales_report names only the year; the others name both months.
  const range = isMonth(v.from_month) && isMonth(v.to_month) ? { from: v.from_month, to: v.to_month } : isCount(v.year) ? calendarYear(v.year) : null;
  if (!range) return null;
  const summary = v.summary === undefined ? null : readSummary(v.summary, range);
  if (v.summary !== undefined && !summary) return null;
  return {
    reportId: v.report_id,
    taskId: v.run_id,
    range,
    status,
    step: isString(v.current_step) ? v.current_step : null,
    reason: isString(v.reason) ? v.reason : null,
    summary,
  };
}

/** What to show for the tool result that opened the widget. */
export function readToolResult(structured: unknown): Shown {
  if (!isFields(structured)) return { kind: "starting" };
  if (Array.isArray(structured.recent)) {
    const reports = readAll(structured.recent, readReport);
    return reports ? { kind: "list", reports } : { kind: "unreadable" };
  }
  const partial = !isFields(structured.report);
  const fields = isFields(structured.report) ? structured.report : structured;
  if (!isId(fields.report_id)) return { kind: "starting" };
  const report = readReport(fields);
  return report ? { kind: "report", report, partial } : { kind: "unreadable" };
}

/** The same report again from get_report_status, or null if the reply is anything else. */
export function readReply(reply: { isError?: boolean; structuredContent?: unknown }, reportId: string): Report | null {
  if (reply.isError) return null;
  const shown = readToolResult(reply.structuredContent);
  return shown.kind === "report" && shown.report.reportId === reportId ? shown.report : null;
}

export interface Progress {
  text: string;
  /** Months finished, and months in all. */
  done: number;
  total: number;
}

/** Real progress, from the step the Workflow last saved; never a guess from the clock. */
export function progressOf(r: Report): Progress {
  const total = countMonths(r.range);
  const at = monthsOf(r.range).indexOf(r.step?.replace(/^month-/, "") ?? "");
  if (at >= 0) return { text: `Month ${at + 1} of ${total}`, done: at, total };
  if (r.step === "totals") return { text: "Adding the months together", done: total, total };
  return { text: `Getting ready to add up ${total} month${total === 1 ? "" : "s"}`, done: 0, total };
}

export const titleOf = (r: Report): string => `Sales report: ${rangeText(r.range)}`;

// --- Asking again ------------------------------------------------------------

export const ASK_EVERY_MS = 5_000;
export const MAX_FAILED = 3;
export const GIVE_UP_MS = 15 * 60_000;

/** Why the widget stopped asking before the report was finished. */
export type Paused = "no-answer" | "too-long";

export interface Watch {
  /** One get_report_status check. null, or a throw, means no usable answer. */
  ask: () => Promise<Report | null>;
  onReport: (report: Report) => void;
  onPaused: (why: Paused) => void;
  /** True to ask at once instead of after the first 5 seconds. */
  now: boolean;
}

/**
 * Asks every 5 seconds until the report is finished, three checks in a row
 * fail, or 15 minutes pass. The next wait starts only after an answer, so a
 * slow server never has two checks from one widget. Returns a stop function.
 */
export function watchReport({ ask, onReport, onPaused, now }: Watch): () => void {
  const giveUpAt = Date.now() + GIVE_UP_MS;
  let stopped = false;
  let failed = 0;
  let timer: ReturnType<typeof setTimeout>;

  const check = async () => {
    const report = await ask().catch(() => null);
    if (stopped) return; // the widget closed, or follows another report now
    failed = report ? 0 : failed + 1;
    if (report) onReport(report);
    if (report && isFinished(report.status)) return;
    if (failed >= MAX_FAILED) return onPaused("no-answer");
    if (Date.now() + ASK_EVERY_MS > giveUpAt) return onPaused("too-long");
    timer = setTimeout(check, ASK_EVERY_MS);
  };

  timer = setTimeout(check, now ? 0 : ASK_EVERY_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
