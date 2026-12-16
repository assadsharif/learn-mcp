// The generate_sales_report Workflow (step 13, instruction 3): adds up one
// company's year of sales, a month at a time, and saves the report to Neon.
//
// A Workflow is a list of named steps. Cloudflare saves what each finished
// step returns, so after a crash or a redeploy the run carries on from the
// first unfinished step instead of starting again, and a step that throws is
// tried again (DB_STEP below). That means any step may run MORE THAN ONCE,
// so each one is written to be idempotent: running it twice leaves Neon
// exactly as running it once. Why, step by step:
//
//   check-starter   reads the report and the starter's membership, then either
//                   marks it running or stops it as refused. Both are guarded
//                   updates (src/report-store.ts): the second run finds the
//                   report already running (same write) or already refused
//                   (no write).
//   month-01..12    one "page" of the year each. Postgres adds up the month and
//                   UPSERTS the lines on their key, so a second run rewrites
//                   the same keys with the same sums. Nothing is ever added
//                   to a running total in JavaScript, which a repeat would
//                   count twice.
//   year-totals     sums the saved month lines into whole-year lines, again
//                   as an upsert, and reads the summary back: same input,
//                   same output.
//   save-report     a guarded update to waiting_approval with the summary;
//                   a second run writes the same summary.
//   stop-report     (only when something went wrong) a guarded update to
//                   refused or failed; a second run changes nothing.
//
// GOVERNANCE (workflow-plan.md, rules G1 to G8):
//   - The run's params hold the step 7 tenant envelope (company, user,
//     request) and never a role: rights are looked up again when used.
//   - Every query goes through forEnvelope (src/db.ts): the tenant router,
//     row-level security, a new connection per step (Workflows rule for
//     Hyperdrive). This file never imports the database driver.
//   - The starter's membership is checked again when the run starts, and a
//     report that isn't this company's is left alone.
//   - Instruction 5 adds the wait for an admin's approval and the re-check
//     right before publishing.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forEnvelope } from "./db";
import { errorCode, logEvent } from "./log";
import { currentRole } from "./member-role";
import {
  MONTHS,
  type Month,
  type ReportSummary,
  type StopStatus,
  lockReport,
  markStep,
  saveSummary,
  stopReport,
  writeMonthLines,
  writeYearTotals,
} from "./report-store";
import { TenantEnvelopeSchema } from "./tenant-context";

// The names in cloudflare.config.ts. The Workflow's name carries the step
// number, like the queues, so a later step's Workflow never shares its runs.
export const SALES_REPORT_WORKFLOW = "learn-mcp-step-13-sales-report";

// What start_sales_report (instruction 4) passes when it creates a run.
export const ReportParamsSchema = z.object({
  tenant: TenantEnvelopeSchema,
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
});
export type ReportParams = z.infer<typeof ReportParamsSchema>;

// The run's ID is the report's ID with a prefix, so the report row in Neon is
// the map from company to run. IDs are random: nobody can guess another
// company's run.
export const runIdOf = (reportId: string): string => `rpt-${reportId}`;

// Every database step: 5 more tries if it throws (Neon waking up, a dropped
// connection), waiting 10 s, then 20 s, 40 s... and each try cut off after a
// minute. These are Cloudflare's defaults apart from the timeout, written out
// so they are visible and tested.
export const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
  timeout: "1 minute",
};

export const STEP = {
  checkStarter: "check-starter",
  month: (m: Month) => `month-${String(m).padStart(2, "0")}`,
  yearTotals: "year-totals",
  saveReport: "save-report",
  stopReport: "stop-report",
} as const;

export const NOT_A_MEMBER = "The person who started this report is no longer a member of the company.";
export const GAVE_UP = "The server couldn't build this report after several tries. Start it again.";

// What a run ends with (its `output` in the Workflow's status).
export type RunOutcome = { reportId: string; outcome: "waiting_approval" | "refused" | "stopped" | "mismatch" };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<RunOutcome> {
    // Checked outside any step: it reads only the event, so it gives the same
    // answer every time the run replays. A bad payload can never get better,
    // so retrying is pointless.
    const parsed = ReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("This report run was started with bad parameters.");
    const p = parsed.data;
    const { orgId } = p.tenant;
    const log = (name: string, outcome: string, code?: string) =>
      logEvent({ event: "report_step", orgId, reportId: p.reportId, step: name, outcome, ...(code ? { code } : {}) });

    try {
      // 1. Is the report this company's, still to do, and is its starter
      //    still a member? (Members may start reports; the role isn't needed.)
      const start = await step.do(STEP.checkStarter, DB_STEP, () =>
        forEnvelope(p.tenant, async (db, org) => {
          const report = await lockReport(db, org, p.reportId);
          // Not this company's report, or not this person's: write nothing.
          if (!report || report.createdBy !== p.tenant.userId || report.year !== p.year) return "mismatch" as const;
          if (report.status !== "queued" && report.status !== "running") return "stopped" as const;
          if ((await currentRole(p.tenant.userId, org)) === null) {
            await stopReport(db, org, p.reportId, "refused", NOT_A_MEMBER);
            return "refused" as const;
          }
          await markStep(db, org, p.reportId, STEP.checkStarter);
          return "ok" as const;
        }),
      );
      log(STEP.checkStarter, start);
      if (start !== "ok") return { reportId: p.reportId, outcome: start };

      // 2. The year, one month (page) at a time. Each month's sums are saved
      //    by its own step, so a failure in November doesn't redo January.
      for (const month of MONTHS) {
        const name = STEP.month(month);
        const done = await step.do(name, DB_STEP, () =>
          forEnvelope(p.tenant, async (db, org) => {
            // Stopped meanwhile? Then add nothing.
            if (!(await markStep(db, org, p.reportId, name))) return null;
            return writeMonthLines(db, org, p.reportId, p.year, month);
          }),
        );
        if (done === null) return { reportId: p.reportId, outcome: "stopped" };
      }

      // 3. Whole-year product and customer totals, and the summary.
      const summary: ReportSummary | null = await step.do(STEP.yearTotals, DB_STEP, () =>
        forEnvelope(p.tenant, async (db, org) => {
          if (!(await markStep(db, org, p.reportId, STEP.yearTotals))) return null;
          return writeYearTotals(db, org, p.reportId, p.year);
        }),
      );
      if (summary === null) return { reportId: p.reportId, outcome: "stopped" };

      // 4. Save it. Instruction 5 adds the wait for approval after this.
      const saved = await step.do(STEP.saveReport, DB_STEP, () =>
        forEnvelope(p.tenant, (db, org) => saveSummary(db, org, p.reportId, summary)),
      );
      log(STEP.saveReport, saved ? "ok" : "stopped");
      return { reportId: p.reportId, outcome: saved ? "waiting_approval" : "stopped" };
    } catch (err) {
      // A step used up its retries. Record why, in words the user can read,
      // then let the run end as errored so the dashboard shows it too.
      log("run", "failed", errorCode(err));
      await this.stop(step, p, "failed", GAVE_UP);
      throw err;
    }
  }

  // Its own step, so recording the stop is retried and saved like the rest.
  private async stop(step: WorkflowStep, p: ReportParams, status: StopStatus, reason: string): Promise<void> {
    await step.do(STEP.stopReport, DB_STEP, () => forEnvelope(p.tenant, (db, org) => stopReport(db, org, p.reportId, status, reason)));
  }
}
