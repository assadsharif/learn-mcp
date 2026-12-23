// How a sales report is shown: the words for each status, and the one result
// that get_report_status, generate_sales_report and tasks/get all give, so a
// report reads the same whichever way an app asks for it.
// No Workers-only imports, so it can be tested on its own.
import { DEFAULT_PLAN, type PlanId } from "./plans";
import { costText } from "./report-cost";
import { z } from "zod";
import { MONTH_PATTERN, countMonths, monthText, monthsOf, rangeText } from "./report-range.ts";
import { type ReportSummary, ReportSummarySchema, type ReportView, ReportViewSchema, type StoredReport, runIdOf } from "./report-store.ts";

export const STATUS_WORDS: Record<ReportView["status"], string> = {
  queued: "starting",
  awaiting_size_confirmation: "waiting for the person who started it to confirm that a report this large should run",
  running: "being added up",
  waiting_approval: "finished and waiting for an admin's approval (approve_report) before it is published",
  published: "approved and published",
  refused: "stopped (refused)",
  expired: "stopped: nobody approved it in time",
  failed: "stopped: it failed",
  cancelled: "cancelled",
};

export const ReportOutput = ReportViewSchema.extend({
  run_id: z.string(),
  // The Workflow run's own state (queued, running, waiting, errored...),
  // only while the report is being built.
  run_status: z.string().optional(),
  summary: ReportSummarySchema.optional(),
});

export const rangeOf = (r: Pick<ReportView, "from_month" | "to_month">) => ({ from: r.from_month, to: r.to_month });

const summaryText = (s: ReportSummary, r: ReportView) =>
  [
    `${rangeText(rangeOf(r))}: revenue Rs ${s.revenue} from ${s.orders} order(s), ${s.units} unit(s).`,
    s.topProducts.length > 0 ? `Top products: ${s.topProducts.map((p) => `${p.name} (Rs ${p.revenue})`).join(", ")}.` : "",
    s.topCustomers.length > 0 ? `Top customers: ${s.topCustomers.map((c) => `${c.name} (Rs ${c.revenue})`).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

export const reportText = (r: StoredReport) =>
  [
    `Report ${r.report_id} for ${rangeText(rangeOf(r))} is ${STATUS_WORDS[r.status]}.`,
    r.status === "running" || r.status === "queued" ? `Current step: ${r.current_step ?? "not started yet"}.` : "",
    r.reason ? `Reason: ${r.reason}` : "",
    r.summary && (r.status === "waiting_approval" || r.status === "published") ? summaryText(r.summary, r) : "",
  ]
    .filter(Boolean)
    .join(" ");

// One report as a tool result: text for the model, fields for the app.
export function reportResult(stored: StoredReport, runStatus?: string) {
  const { summary, approx_orders: _approx, ...view } = stored;
  const report: z.infer<typeof ReportOutput> = {
    ...view,
    run_id: runIdOf(stored.report_id),
    ...(runStatus ? { run_status: runStatus } : {}),
    ...(summary && (stored.status === "waiting_approval" || stored.status === "published") ? { summary } : {}),
  };
  return { content: [{ type: "text" as const, text: reportText(stored) }], structuredContent: { report } };
}

// How far a report being built has got, from the step the Workflow last
// saved in Neon: real progress, never a guess, for example
// "Adding up month 4 of 18 (June 2025)."
export function progressMessage(r: StoredReport): string {
  const month = r.current_step?.replace(/^month-/, "") ?? "";
  if (MONTH_PATTERN.test(month)) {
    return `Adding up month ${monthsOf(rangeOf(r)).indexOf(month) + 1} of ${countMonths(rangeOf(r))} (${monthText(month)}).`;
  }
  if (r.current_step === "totals") return "Adding the months together.";
  return "Starting the report.";
}

// The question a big report asks before it runs.
export function sizeQuestion(r: StoredReport, plan: PlanId = DEFAULT_PLAN): string {
  const orders = r.approx_orders === null ? "" : ` and about ${r.approx_orders} order(s)`;
  return `This report covers ${countMonths(rangeOf(r))} months (${rangeText(rangeOf(r))})${orders}. That is more than a year, so it takes longer to build. It uses ${costText(rangeOf(r), plan)}. Build it?`;
}
