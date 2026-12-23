// Starting a sales report: the one way both start_sales_report and the
// generate_sales_report task do it (step 14 moved it here from the tool).
//
// Order matters. The report is recorded in Neon first, then its Workflow run
// is created, and only then does anyone get an ID back. So an ID an app
// holds always leads to a real report (the Tasks rule of durable creation),
// and the run always finds its row.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { errorCode, logDbFailure, logEvent } from "./log";
import { span } from "./trace";
import type { PlanId } from "./plans";
import { chargeReport, refundReport } from "./report-charge";
import { notEnoughCalls } from "./report-cost";
import { CONFIRM_ABOVE_MONTHS, type MonthRange, countMonths } from "./report-range";
import { type RecordedReport, type StoredReport, createReport, readReports, runIdOf, stopReport } from "./report-store";
import type { ReportParams } from "./sales-report-workflow";
import type { TenantEnvelope } from "./tenant-context";

// How the caller reaches the database: forTenant in a tool, forEnvelope in
// the task store. Either way it is the tenant router, with the company set.
export type Query = <T>(fn: (db: Client, orgId: string) => Promise<T>) => Promise<T>;

export const NOT_STARTED = "The report couldn't be started, so nothing was added up. Wait a moment and try the same call again; that is safe.";

export type StartedReport = { ok: true; recorded: RecordedReport; report: StoredReport } | { ok: false; message: string };

// Throws only when the database fails; `ok: false` means the run couldn't be
// created, or the month's allowance is too small, and the report is marked
// failed. `plan` is the company's plan now: the run stops if it drops later.
export async function startReport(query: Query, tenant: TenantEnvelope, range: MonthRange, sizeConfirmed: boolean, plan: PlanId): Promise<StartedReport> {
  const { recorded, report } = await query(async (db, orgId) => {
    const recorded = await createReport(db, orgId, { userId: tenant.userId, requestId: tenant.requestId, range });
    return { recorded, report: (await readReports(db, orgId, tenant.userId, recorded.reportId))[0]! };
  });
  const { reportId } = recorded;

  // Start the run: for a new report, or for the caller's own report whose
  // earlier start call stopped before the run was created. A colleague's
  // unfinished report is never restarted with this caller's identity.
  if (recorded.status === "queued" && recorded.createdBy === tenant.userId) {
    const logLine = { event: "report_started", orgId: tenant.orgId, requestId: tenant.requestId, reportId };
    // Step 20: take the report's calls from the monthly allowance. A big report
    // that will still ask its starter is charged when they say yes (src/tasks.ts).
    if (countMonths(range) <= CONFIRM_ABOVE_MONTHS || sizeConfirmed) {
      const charged = await chargeReport(tenant.orgId, plan, reportId, range);
      if (!charged.ok) {
        const message = notEnoughCalls(range, charged.limit - charged.used);
        await query((db, orgId) => stopReport(db, orgId, reportId, "failed", message));
        logEvent({ ...logLine, outcome: "over_plan", plan });
        return { ok: false, message };
      }
    }
    const params: ReportParams = { tenant, reportId, fromMonth: range.from, toMonth: range.to, sizeConfirmed, plan };
    try {
      // Step 18: a trace span for starting the run. Its params carry the tenant
      // envelope, requestId included, and the Workflow logs it at every step.
      await span("workflow create sales-report", { "stockroom.report_id": reportId, "stockroom.request_id": tenant.requestId }, () =>
        env.SALES_REPORT.create({ id: runIdOf(reportId), params }),
      );
      logEvent({ ...logLine, outcome: "ok" });
    } catch (err) {
      // The run may already exist (an earlier identical call created it).
      const exists = await env.SALES_REPORT.get(runIdOf(reportId)).then(
        () => true,
        () => false,
      );
      if (!exists) {
        logEvent({ ...logLine, outcome: "workflow_error", code: errorCode(err) });
        await refundReport(tenant.orgId, reportId).catch((e) => logEvent({ ...logLine, outcome: "refund_failed", code: errorCode(e) }));
        await query((db, orgId) => stopReport(db, orgId, reportId, "failed", "The report's job couldn't be started. Start it again.")).catch((e) =>
          logDbFailure("start_report", tenant.orgId, e),
        );
        return { ok: false, message: NOT_STARTED };
      }
    }
  }
  return { ok: true, recorded, report };
}

// The run's live state while a report is being built. Cloudflare keeps a
// finished run for only 3 days on the free plan, so this is extra detail,
// never the answer: Neon is. Any problem reading it just leaves it out.
// Call it only AFTER Neon has shown the report is the caller's company's.
export async function liveRunStatus(reportId: string): Promise<string | undefined> {
  try {
    return (await (await env.SALES_REPORT.get(runIdOf(reportId))).status()).status;
  } catch {
    return undefined;
  }
}
