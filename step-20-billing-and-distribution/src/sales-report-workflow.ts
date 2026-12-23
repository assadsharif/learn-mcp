// The sales report Workflow (step 13, instruction 3; step 14 made it the engine
// behind the generate_sales_report task): adds up one company's sales for 1
// to 24 months, a month at a time, and saves the report to Neon.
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
//   check-size      (step 14) more than 12 months, and nobody has confirmed yet?
//                   A guarded update to awaiting_size_confirmation; a second
//                   run finds it already there (same write).
//   wait-for-size   (step 14) not a step.do: like wait-for-approval below.
//   recheck-member  (step 14) the yes arrived, maybe a day later: is the starter
//                   still a member? In ONE step: cancel, or move back to
//                   running. Both are guarded updates.
//   month-YYYY-MM   one "page" of the report each. Named after the month, so a
//                   replay builds the same names. Postgres adds up the month and
//                   UPSERTS the lines on their key, so a second run rewrites
//                   the same keys with the same sums. Nothing is ever added
//                   to a running total in JavaScript, which a repeat would
//                   count twice.
//   totals          sums the saved month lines into whole-report lines, again
//                   as an upsert, and reads the summary back: same input,
//                   same output.
//   save-report     a guarded update to waiting_approval with the summary;
//                   a second run writes the same summary.
//   wait-for-approval  not a step.do: Cloudflare stores the event it receives,
//                   so a replay gets the same approval back.
//   publish         re-checks both people and publishes, in ONE transaction:
//                   publishing is a guarded update (only a report still
//                   waiting is published), so a second run changes nothing.
//   size-timeout    (step 14, only when nobody answered within a day) a guarded
//                   update to cancelled.
//   stop-report     (only when something went wrong) a guarded update to
//                   refused or failed; a second run changes nothing.
//
// GOVERNANCE (workflow-plan.md, rules G1 to G8):
//   - The run's params hold the step 7 tenant envelope (company, user,
//     request) and never a role: rights are looked up again when used.
//   - Every query goes through forEnvelope (src/db.ts): the tenant router,
//     row-level security, a new connection per step (Workflows rule for
//     Hyperdrive). This file imports only the driver's Client TYPE, never the driver.
//   - The starter's membership is checked again when the run starts, and a
//     report that isn't this company's is left alone.
//   - Step 14: the starter's membership is checked again in EVERY step that
//     writes figures, in the same step as the write, so someone removed in
//     the middle of a long report gets nothing more added up in their name.
//   - Step 20: the same steps also compare the company's plan now with the plan
//     the report was started on, and cancel it if the plan has dropped.
//   - Cancelling (tasks/cancel) marks the row in Neon first and then
//     terminates the run. Should the terminate fail, the next step's guarded
//     update finds the report cancelled and the run ends by itself.
//   - The approval is an event that only approve_report sends, after it has
//     checked the caller is an admin of the report's company. The Workflow
//     still trusts nothing in it: right before publishing it asks the
//     database again whether the approver is STILL an admin and the starter
//     is STILL a member, in the same step that publishes, so there is no gap
//     between the check and the write.
//
// WHILE IT WAITS. After save-report the run reaches step.waitForEvent and
// Cloudflare puts it to sleep (status "waiting"): it holds no Worker, uses
// no CPU, isn't billed for time, and doesn't count toward the free plan's
// 100 running instances. Its finished steps are already saved. When
// approve_report sends the event (or one was sent a moment early: Cloudflare
// buffers it), Cloudflare wakes the run on any machine, replays the saved
// steps from storage without running them again, and carries on with
// publish. If no event comes within APPROVAL_TIMEOUT, waitForEvent throws,
// and the run ends the report as expired.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Client } from "pg";
import { z } from "zod";
import { forEnvelope } from "./db";
import { errorCode, logEvent } from "./log";
import { currentRole } from "./member-role";
import { refundReport } from "./report-charge";
import { PLAN_ENDED, PLAN_IDS, type PlanId, planDropped } from "./plans";
import { CONFIRM_ABOVE_MONTHS, MONTH_PATTERN, countMonths, monthsOf } from "./report-range";
import {
  type ReportSummary,
  type StopStatus,
  askToConfirmSize,
  cancelReport,
  lockReport,
  markStep,
  publishReport,
  saveSummary,
  sizeConfirmed,
  stopReport,
  writeMonthLines,
  writeTotals,
} from "./report-store";
import { type TenantEnvelope, TenantEnvelopeSchema } from "./tenant-context";

// The names in cloudflare.config.ts. The Workflow's name carries the step
// number, like the queues, so a later step's Workflow never shares its runs.
export const SALES_REPORT_WORKFLOW = "learn-mcp-step-20-sales-report";

// What src/report-start.ts passes when it creates a run.
export const ReportParamsSchema = z.object({
  tenant: TenantEnvelopeSchema,
  reportId: z.uuid(),
  fromMonth: z.string().regex(MONTH_PATTERN),
  toMonth: z.string().regex(MONTH_PATTERN),
  // True only when the app can't show the question (no elicitation) and the
  // user already said yes in the chat (generate_sales_report's confirm_large).
  sizeConfirmed: z.boolean().default(false),
  // The company's plan when the report was started (step 20).
  plan: z.enum(PLAN_IDS).default("free"),
});
export type ReportParams = z.input<typeof ReportParamsSchema>;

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
  checkSize: "check-size",
  waitForSize: "wait-for-size",
  sizeTimeout: "size-timeout",
  recheckMember: "recheck-member",
  month: (month: string) => `month-${month}`, // "2026-03"
  totals: "totals",
  saveReport: "save-report",
  waitForApproval: "wait-for-approval",
  publish: "publish",
  stopReport: "stop-report",
  refund: "refund-calls",
  expire: "expire",
} as const;

// The approval event. approve_report sends it; only the type and these two
// fields are read, and the approver is checked again before publishing.
export const APPROVAL_EVENT = "report-approved";
export const ApprovalSchema = z.object({
  approverUserId: z.string().min(1).max(200),
  requestId: z.uuid(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

// How long a built report waits for an admin. A week, so a manager away for
// a long weekend doesn't lose it (Asad's decision, workflow-plan.md part 7).
// Workflows allows 1 second to 365 days; the default would be 24 hours.
export const APPROVAL_TIMEOUT = "7 days";

// Step 14. The answer to "this is a big report, go ahead?". Only the task
// store (src/tasks.ts) sends it, after checking who is answering; a "no"
// never reaches the run, because the store cancels it instead.
export const SIZE_EVENT = "size-confirmed";
export const SizeAnswerSchema = z.object({ confirmed: z.literal(true) });
export const SIZE_TIMEOUT = "1 day";

export const NOT_CONFIRMED = "Nobody confirmed in time that this large report should run, so it was cancelled. Start it again.";
export const DECLINED = "You chose not to run it.";
export const NOT_A_MEMBER = "The person who started this report is no longer a member of the company.";
export const GAVE_UP = "The server couldn't build this report after several tries. Start it again.";
export const APPROVER_NOT_ADMIN = "The person who approved this report is no longer an admin of the company, so it was not published.";
export const STARTER_GONE = "The person who started this report is no longer a member of the company, so it was not published.";
export const BAD_APPROVAL = "The approval couldn't be read, so the report was not published.";
export const EXPIRED = "Nobody approved this report within 7 days, so it was not published. Start it again.";

// What a run ends with (its `output` in the Workflow's status).
export type RunOutcome = { reportId: string; outcome: "published" | "refused" | "expired" | "cancelled" | "stopped" | "mismatch" };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<RunOutcome> {
    // Checked outside any step: it reads only the event, so it gives the same
    // answer every time the run replays. A bad payload can never get better,
    // so retrying is pointless.
    const parsed = ReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("This report run was started with bad parameters.");
    const p = parsed.data;
    const range = { from: p.fromMonth, to: p.toMonth };
    const { orgId } = p.tenant;
    const log = (name: string, outcome: string, code?: string) =>
      logEvent({ event: "report_step", orgId, requestId: p.tenant.requestId, reportId: p.reportId, step: name, outcome, ...(code ? { code } : {}) });

    try {
      // 1. Is the report this company's, still to do, and is its starter
      //    still a member? (Members may start reports; the role isn't needed.)
      const start = await step.do(STEP.checkStarter, DB_STEP, () =>
        forEnvelope(p.tenant, async (db, org, planNow) => {
          const report = await lockReport(db, org, p.reportId);
          // Not this company's report, or not this person's: write nothing.
          if (!report || report.createdBy !== p.tenant.userId || report.range.from !== range.from || report.range.to !== range.to) return "mismatch" as const;
          if (report.status !== "queued" && report.status !== "running") return "stopped" as const;
          if ((await currentRole(p.tenant.userId, org)) === null) {
            await stopReport(db, org, p.reportId, "refused", NOT_A_MEMBER);
            return "refused" as const;
          }
          if (planDropped(p.plan, planNow)) {
            await cancelReport(db, org, p.reportId, PLAN_ENDED);
            return "cancelled" as const;
          }
          await markStep(db, org, p.reportId, STEP.checkStarter);
          return "ok" as const;
        }),
      );
      log(STEP.checkStarter, start);
      if (start !== "ok") return { reportId: p.reportId, outcome: start };

      // 2. A big report: stop and ask its starter first (step 14). The run
      //    sleeps, at no cost, until the task store sends the yes.
      if (countMonths(range) > CONFIRM_ABOVE_MONTHS && !p.sizeConfirmed) {
        const asked = await step.do(STEP.checkSize, DB_STEP, () => forEnvelope(p.tenant, (db, org) => askToConfirmSize(db, org, p.reportId, STEP.checkSize)));
        log(STEP.checkSize, asked ? "ok" : "stopped");
        if (!asked) return { reportId: p.reportId, outcome: "stopped" };

        const answer = await step.waitForEvent(STEP.waitForSize, { type: SIZE_EVENT, timeout: SIZE_TIMEOUT }).catch(() => null);
        if (answer === null || !SizeAnswerSchema.safeParse(answer.payload).success) {
          await step.do(STEP.sizeTimeout, DB_STEP, () => forEnvelope(p.tenant, (db, org) => cancelReport(db, org, p.reportId, NOT_CONFIRMED)));
          log(STEP.waitForSize, "cancelled");
          return { reportId: p.reportId, outcome: "cancelled" };
        }

        const resumed = await step.do(STEP.recheckMember, DB_STEP, () =>
          forEnvelope(p.tenant, async (db, org, planNow) => {
            const stop = (await currentRole(p.tenant.userId, org)) === null ? NOT_A_MEMBER : planDropped(p.plan, planNow) ? PLAN_ENDED : null;
            if (stop) {
              await cancelReport(db, org, p.reportId, stop);
              return "cancelled" as const;
            }
            return (await sizeConfirmed(db, org, p.reportId, STEP.recheckMember)) ? ("ok" as const) : ("stopped" as const);
          }),
        );
        log(STEP.recheckMember, resumed);
        if (resumed !== "ok") return { reportId: p.reportId, outcome: resumed };
      }

      // Runs before every write of figures, in the same transaction's step:
      // false when the report was stopped or cancelled meanwhile, or when its
      // starter has left the company, or (step 20) the company's plan was
      // cancelled or reduced (then it is cancelled here).
      const mayGoOn = async (db: Client, org: string, name: string, planNow: PlanId): Promise<boolean> => {
        const stop = (await currentRole(p.tenant.userId, org)) === null ? NOT_A_MEMBER : planDropped(p.plan, planNow) ? PLAN_ENDED : null;
        if (stop) {
          await cancelReport(db, org, p.reportId, stop);
          return false;
        }
        return markStep(db, org, p.reportId, name);
      };

      // 3. One month (page) at a time. Each month's sums are saved by its own
      //    step, so a failure in November doesn't redo January.
      for (const [i, month] of monthsOf(range).entries()) {
        const name = STEP.month(month);
        const done = await step.do(name, DB_STEP, () =>
          forEnvelope(p.tenant, async (db, org, planNow) => ((await mayGoOn(db, org, name, planNow)) ? writeMonthLines(db, org, p.reportId, month, i + 1) : null)),
        );
        if (done === null) return { reportId: p.reportId, outcome: "stopped" };
      }

      //    Whole-report product and customer totals, and the summary.
      const summary: ReportSummary | null = await step.do(STEP.totals, DB_STEP, () =>
        forEnvelope(p.tenant, async (db, org, planNow) => ((await mayGoOn(db, org, STEP.totals, planNow)) ? writeTotals(db, org, p.reportId, range) : null)),
      );
      if (summary === null) return { reportId: p.reportId, outcome: "stopped" };

      // 4. Save it, as waiting for approval.
      const saved = await step.do(STEP.saveReport, DB_STEP, () =>
        forEnvelope(p.tenant, (db, org) => saveSummary(db, org, p.reportId, summary)),
      );
      log(STEP.saveReport, saved ? "ok" : "stopped");
      if (!saved) return { reportId: p.reportId, outcome: "stopped" };

      // 5. Wait for an admin's approval: asleep, for up to a week (see above).
      // The only thing waitForEvent throws for is the timeout: null here.
      const event = await step.waitForEvent<Approval>(STEP.waitForApproval, { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT }).catch(() => null);
      if (event === null) {
        await step.do(STEP.expire, DB_STEP, () => forEnvelope(p.tenant, (db, org) => stopReport(db, org, p.reportId, "expired", EXPIRED)));
        log(STEP.waitForApproval, "expired");
        return { reportId: p.reportId, outcome: "expired" };
      }

      // 6. Re-check both people, then publish, in one transaction.
      const published = await step.do(STEP.publish, DB_STEP, () =>
        forEnvelope(p.tenant, async (db, org) => {
          const approval = ApprovalSchema.safeParse(event.payload);
          const refuse = async (why: string) => {
            await stopReport(db, org, p.reportId, "refused", why);
            return "refused" as const;
          };
          if (!approval.success) return refuse(BAD_APPROVAL);
          const report = await lockReport(db, org, p.reportId);
          if (!report || report.status !== "waiting_approval") return report?.status === "published" ? ("published" as const) : ("stopped" as const);
          // Asked now, from D1, not when the run began or the button was pressed.
          if ((await currentRole(approval.data.approverUserId, org)) !== "admin") return refuse(APPROVER_NOT_ADMIN);
          if ((await currentRole(p.tenant.userId, org)) === null) return refuse(STARTER_GONE);
          await publishReport(db, org, p.reportId, approval.data.approverUserId);
          return "published" as const;
        }),
      );
      log(STEP.publish, published);
      return { reportId: p.reportId, outcome: published };
    } catch (err) {
      // A step used up its retries. Record why, in words the user can read,
      // then let the run end as errored so the dashboard shows it too.
      log("run", "failed", errorCode(err));
      // Step 20: the company paid calls for a report it won't get, so they go
      // back, once (the report's ID is the key). A problem here must not keep
      // the report from being marked failed.
      await step
        .do(STEP.refund, DB_STEP, () => refundReport(orgId, p.reportId))
        .catch((e) => log(STEP.refund, "failed", errorCode(e)));
      await this.stop(step, p, "failed", GAVE_UP);
      throw err;
    }
  }

  // Its own step, so recording the stop is retried and saved like the rest.
  private async stop(step: WorkflowStep, p: { tenant: TenantEnvelope; reportId: string }, status: StopStatus, reason: string): Promise<void> {
    await step.do(STEP.stopReport, DB_STEP, () => forEnvelope(p.tenant, (db, org) => stopReport(db, org, p.reportId, status, reason)));
  }
}
