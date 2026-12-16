// The generate_sales_report Workflow (step 13, instruction 3), run in the
// Workers runtime with Cloudflare's Workflow test helpers. The tools that
// start and check a run come in instruction 4, so each test here records the
// report row itself (as start_sales_report will) and creates the run.
//
// What is proven:
//   - a member's run adds up the year, saves the report and waits for approval;
//   - a starter who is no longer a member is refused, and nothing is added up;
//   - another company's envelope can't touch the report: nothing is written;
//   - a step that fails once is retried, and the result is the same;
//   - a step that keeps failing ends the report as failed, with a reason.
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { createReport } from "../../src/report-store";
import { GAVE_UP, NOT_A_MEMBER, type ReportParams, type RunOutcome, STEP, runIdOf } from "../../src/sales-report-workflow";
import { inTenantTransaction } from "../../src/tenant";
import { withOwnerDb } from "../owner-db";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("report");
});

const asA = <T>(fn: (db: Client) => Promise<T>) => withOwnerDb((db) => inTenantTransaction(db, c.aAdmin.orgId, () => fn(db)));

// Records A's report for `year`, started by `userId`, and the run's params.
async function newReport(year: number, userId = c.aMember.userId): Promise<ReportParams> {
  const { reportId } = await asA((db) => createReport(db, c.aAdmin.orgId, { userId, requestId: crypto.randomUUID(), year }));
  return { tenant: { orgId: c.aAdmin.orgId, userId, requestId: crypto.randomUUID() }, reportId, year };
}

const reportOf = (reportId: string) =>
  asA(async (db) => {
    const r = (await db.query("SELECT status, current_step, reason, summary FROM sales_reports WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, reportId])).rows[0];
    const lines = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM sales_report_lines WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, reportId])).rows[0]!.n;
    return { ...r, lines };
  });

describe("generate_sales_report", () => {
  it("adds up a member's year, saves the report and leaves it waiting for approval", async () => {
    const params = await newReport(2026);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "waiting_approval" } satisfies RunOutcome);

    const march = (await run.waitForStepResult({ name: STEP.month(3) })) as { orders: number };
    expect(march.orders).toBeGreaterThan(0);
    const report = await reportOf(params.reportId);
    expect(report).toMatchObject({ status: "waiting_approval", current_step: STEP.saveReport, reason: null });
    expect(report.summary.year).toBe(2026);
    expect(report.summary.orders).toBeGreaterThan(0);
    expect(report.summary.months).toHaveLength(12);
    expect(report.lines).toBeGreaterThan(12);
  });

  it("refuses a starter who is no longer a member, and adds up nothing", async () => {
    // A user ID with no membership in A: what a removed person looks like.
    const params = await newReport(2027, "user-removed-before-the-run");
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "refused" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "refused", reason: NOT_A_MEMBER, lines: 0 });
  });

  it("another company's envelope can't touch the report", async () => {
    const params = await newReport(2028);
    // B's admin, B's company, A's report ID: as if someone guessed it.
    const forged: ReportParams = { ...params, tenant: { orgId: c.bAdmin.orgId, userId: c.bAdmin.userId, requestId: crypto.randomUUID() } };
    const id = `${runIdOf(params.reportId)}-forged`;
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, id);
    await env.SALES_REPORT.create({ id, params: forged });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "mismatch" } satisfies RunOutcome);
    // A's report is untouched: still queued, no lines.
    expect(await reportOf(params.reportId)).toMatchObject({ status: "queued", current_step: null, lines: 0 });
  });

  it("retries a month that fails once, and still finishes", async () => {
    const params = await newReport(2029);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: STEP.month(3) }, new Error("Neon is waking up"), 1);
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("complete");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "waiting_approval", reason: null });
  });

  it("ends the report as failed, with a reason, when a step keeps failing", async () => {
    const params = await newReport(2030);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: STEP.month(5) }, new Error("Neon is down"));
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("errored");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "failed", reason: GAVE_UP });
  });
});
