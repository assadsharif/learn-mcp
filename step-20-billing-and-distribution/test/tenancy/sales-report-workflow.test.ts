// The generate_sales_report Workflow (step 13, instructions 3 and 5), run in the
// Workers runtime with Cloudflare's Workflow test helpers. The tools that
// start and check a run come in instruction 4, so each test here records the
// report row itself (as start_sales_report will) and creates the run.
//
// What is proven:
//   - a member's run adds up the year, saves the report, waits for approval,
//     and publishes once an admin's approval arrives;
//   - right before publishing, an approver who isn't (or is no longer) an
//     admin, or a starter who is no longer a member, ends it as refused;
//   - with no approval in time, the report ends as expired;
//   - a starter who is no longer a member is refused, and nothing is added up;
//   - another company's envelope can't touch the report: nothing is written;
//   - a step that fails once is retried, and the result is the same;
//   - a step that keeps failing ends the report as failed, with a reason.
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { type MonthRange, calendarYear, monthsOf } from "../../src/report-range";
import { createReport, runIdOf } from "../../src/report-store";
import {
  APPROVAL_EVENT,
  APPROVER_NOT_ADMIN,
  EXPIRED,
  GAVE_UP,
  NOT_A_MEMBER,
  type ReportParams,
  type RunOutcome,
  STARTER_GONE,
  NOT_CONFIRMED,
  SIZE_EVENT,
  STEP,
} from "../../src/sales-report-workflow";
import { companyUsageFor } from "../../src/company-usage";
import { monthKey } from "../../src/plans";
import { chargeReport } from "../../src/report-charge";
import { inTenantTransaction } from "../../src/tenant";
import { signUp } from "../oauth";
import { withOwnerDb } from "../owner-db";
import { type Companies, setRole, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("report");
});

const asA = <T>(fn: (db: Client) => Promise<T>) => withOwnerDb((db) => inTenantTransaction(db, c.aAdmin.orgId, () => fn(db)));

// Records A's report for a year or a range, started by `userId`, and the run's params.
async function newReport(yearOrRange: number | MonthRange, userId = c.aMember.userId): Promise<ReportParams> {
  const range = typeof yearOrRange === "number" ? calendarYear(yearOrRange) : yearOrRange;
  const { reportId } = await asA((db) => createReport(db, c.aAdmin.orgId, { userId, requestId: crypto.randomUUID(), range }));
  return { tenant: { orgId: c.aAdmin.orgId, userId, requestId: crypto.randomUUID() }, reportId, fromMonth: range.from, toMonth: range.to };
}

const reportOf = (reportId: string) =>
  asA(async (db) => {
    const r = (await db.query("SELECT status, current_step, reason, summary, approved_by, published_at FROM sales_reports WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, reportId])).rows[0];
    const lines = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM sales_report_lines WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, reportId])).rows[0]!.n;
    return { ...r, lines };
  });

// A user who is a member of A for this test only, so they can be removed.
async function newMemberOfA(role: "admin" | "member"): Promise<string> {
  const { userId } = await signUp(`temp.${crypto.randomUUID().slice(0, 8)}@tenancy.test`);
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), c.aAdmin.orgId, userId, role, new Date().toISOString())
    .run();
  return userId;
}
const removeFromA = (userId: string) => env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(c.aAdmin.orgId, userId).run();

// The approval approve_report sends.
const approve = async (reportId: string, approverUserId: string) =>
  (await env.SALES_REPORT.get(runIdOf(reportId))).sendEvent({ type: APPROVAL_EVENT, payload: { approverUserId, requestId: crypto.randomUUID() } });

describe("generate_sales_report", () => {
  it("adds up a member's year, waits for approval, and publishes when an admin approves", async () => {
    const params = await newReport(2026);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });

    const march = (await run.waitForStepResult({ name: STEP.month("2026-03") })) as { orders: number };
    expect(march.orders).toBeGreaterThan(0);
    const report = await reportOf(params.reportId);
    expect(report).toMatchObject({ status: "waiting_approval", current_step: STEP.saveReport, reason: null, approved_by: null });
    expect(report.summary.year).toBe(2026);
    expect(report.summary.orders).toBeGreaterThan(0);
    expect(report.summary.months).toHaveLength(12);
    expect(report.lines).toBeGreaterThan(12);

    // The run sleeps at wait-for-approval until the event comes.
    await approve(params.reportId, c.aAdmin.userId);
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "published" } satisfies RunOutcome);
    const done = await reportOf(params.reportId);
    expect(done).toMatchObject({ status: "published", current_step: STEP.publish, approved_by: c.aAdmin.userId });
    expect(done.published_at).not.toBeNull();
  });

  it("refuses an approval from someone who isn't an admin, and publishes nothing", async () => {
    const params = await newReport(2023);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });
    // A member's approval, as if it got past approve_report somehow.
    await approve(params.reportId, c.aMember.userId);
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "refused" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "refused", reason: APPROVER_NOT_ADMIN, approved_by: null });
  });

  it("refuses an admin from another company", async () => {
    const params = await newReport(2022);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });
    await approve(params.reportId, c.bAdmin.userId);
    await run.waitForStatus("complete");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "refused", reason: APPROVER_NOT_ADMIN });
  });

  it("refuses an approver demoted after approving: the role is checked right before publishing", async () => {
    const admin = await newMemberOfA("admin");
    const params = await newReport(2021);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });
    // They were an admin when they pressed approve; demoted before the run publishes.
    await setRole(c.aAdmin.orgId, admin, "member");
    await approve(params.reportId, admin);
    await run.waitForStatus("complete");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "refused", reason: APPROVER_NOT_ADMIN, approved_by: null });
  });

  it("refuses when the starter was removed while the report waited", async () => {
    const starter = await newMemberOfA("member");
    const params = await newReport(2020, starter);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });
    await removeFromA(starter);
    await approve(params.reportId, c.aAdmin.userId);
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "refused" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "refused", reason: STARTER_GONE, approved_by: null });
  });

  it("ends the report as expired when nobody approves it in time", async () => {
    const params = await newReport(2019);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      await m.forceEventTimeout({ name: STEP.waitForApproval });
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "expired" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "expired", reason: EXPIRED });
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
      await m.mockStepError({ name: STEP.month("2029-03") }, new Error("Neon is waking up"), 1);
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.saveReport });
    expect(await reportOf(params.reportId)).toMatchObject({ status: "waiting_approval", reason: null });
  });

  it("ends the report as failed, with a reason, when a step keeps failing, and gives its calls back", async () => {
    const params = await newReport(2030);
    const usedNow = async () => (await companyUsageFor(c.aAdmin.orgId).snapshot(monthKey(), "free")).used;
    const before = await usedNow();
    await chargeReport(c.aAdmin.orgId, "free", params.reportId, { from: params.fromMonth, to: params.toMonth });
    expect(await usedNow()).toBe(before + 60);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: STEP.month("2030-05") }, new Error("Neon is down"));
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("errored");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "failed", reason: GAVE_UP });
    expect(await usedNow()).toBe(before);
  });
});

// Step 14: more than 12 months waits for the starter's yes.
describe("a report of more than 12 months", () => {
  const sayYes = async (reportId: string) => (await env.SALES_REPORT.get(runIdOf(reportId))).sendEvent({ type: SIZE_EVENT, payload: { confirmed: true } });

  it("adds up nothing until the yes arrives, then builds every month", async () => {
    const range = { from: "2025-04", to: "2026-09" };
    const params = await newReport(range);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.checkSize });
    expect(await reportOf(params.reportId)).toMatchObject({ status: "awaiting_size_confirmation", lines: 0 });

    await sayYes(params.reportId);
    await run.waitForStepResult({ name: STEP.saveReport });
    const report = await reportOf(params.reportId);
    expect(report.status).toBe("waiting_approval");
    expect(report.summary.months.map((m: { year_month: string }) => m.year_month)).toEqual(monthsOf(range));
  });

  it("is cancelled when nobody answers in time", async () => {
    const params = await newReport({ from: "2025-05", to: "2026-09" });
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      await m.forceEventTimeout({ name: STEP.waitForSize });
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "cancelled" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "cancelled", reason: NOT_CONFIRMED, lines: 0 });
  });

  it("is cancelled, with nothing added up, when the starter was removed before the yes was acted on", async () => {
    const starter = await newMemberOfA("member");
    const params = await newReport({ from: "2025-06", to: "2026-09" }, starter);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.checkSize });
    await removeFromA(starter);
    // The yes gets through anyway, as if sent a moment before the removal.
    await sayYes(params.reportId);
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: params.reportId, outcome: "cancelled" } satisfies RunOutcome);
    expect(await reportOf(params.reportId)).toMatchObject({ status: "cancelled", reason: NOT_A_MEMBER, lines: 0 });
  });

  it("a starter removed in the middle of the months stops the rest", async () => {
    const starter = await newMemberOfA("member");
    const params = await newReport({ from: "2026-01", to: "2026-06" }, starter);
    await using run = await introspectWorkflowInstance(env.SALES_REPORT, runIdOf(params.reportId));
    await run.modify(async (m) => {
      // April fails once, so the run pauses 10 s before trying it again.
      await m.mockStepError({ name: STEP.month("2026-04") }, new Error("Neon is waking up"), 1);
    });
    await env.SALES_REPORT.create({ id: runIdOf(params.reportId), params });
    await run.waitForStepResult({ name: STEP.month("2026-03") });
    const before = (await reportOf(params.reportId)).lines;
    expect(before).toBeGreaterThan(0);
    await removeFromA(starter);
    await run.waitForStatus("complete");
    expect(await reportOf(params.reportId)).toMatchObject({ status: "cancelled", reason: NOT_A_MEMBER, lines: before });
  });
});
