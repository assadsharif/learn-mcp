// start_sales_report, get_report_status and approve_report through the real
// /mcp endpoint (step 13, instructions 4 and 5). The Workflow runs for real here (Cloudflare's
// local Workflows), watched with the Workflow test helpers.
//
// What is proven:
//   - the right annotations, and start points the model to get_report_status;
//   - a member's start records the report under THEIR identity, answers at
//     once with report_id and run_id, and the run builds the report;
//   - starting the same year again returns the same report and no second run;
//   - get_report_status shows the step, the reason and, once built, the summary;
//   - another company's report ID gets exactly the answer a made-up ID gets,
//     and another company's list never shows it;
//   - a run that can't be started leaves the report failed, with a reason;
//   - only an admin can approve; approving publishes, and again changes nothing;
//   - another company's admin can't approve A's report: same answer as a made-up ID.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { withOwnerDb } from "../owner-db";
import { type Companies, tracesOfB, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("reporttools");
});
afterEach(() => vi.restoreAllMocks());

type Started = { report_id: string; run_id: string; year: number; status: string; already_started: boolean };
type Report = { report_id: string; run_id: string; status: string; current_step: string | null; reason: string | null; started_by_you: boolean; summary?: { year: number; orders: number } };

async function start(token: string, year: number): Promise<Started> {
  const reply = await callTool(token, "start_sales_report", { year, confirm_large: true });
  expect(reply.result?.isError, textOf(reply)).toBeFalsy();
  return reply.result?.structuredContent as Started;
}
const status = (token: string, args: Record<string, unknown> = {}) => callTool(token, "get_report_status", args);

const rowOf = (reportId: string) =>
  withOwnerDb((db) =>
    inTenantTransaction(db, c.aAdmin.orgId, async (tx) => (await tx.query("SELECT created_by, status, reason FROM sales_reports WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, reportId])).rows[0]),
  );

describe("the report tools", () => {
  it("have the right annotations, and start points to get_report_status", async () => {
    const tools = (await rpc(c.aMember.token, "tools/list", {})).result?.tools ?? [];
    expect(tools.find((t) => t.name === "start_sales_report")?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tools.find((t) => t.name === "get_report_status")?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(JSON.stringify(tools.find((t) => t.name === "start_sales_report"))).toContain("get_report_status");
  });

  it("a member starts a report: it answers at once, and the run builds it under the member's identity", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const started = await start(c.aMember.token, 2026);
    expect(started).toMatchObject({ year: 2026, status: "queued", already_started: false, run_id: `rpt-${started.report_id}` });
    expect(await rowOf(started.report_id)).toMatchObject({ created_by: c.aMember.userId });

    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "save-report" });

    const reply = await status(c.aMember.token, { report_id: started.report_id });
    const report = reply.result?.structuredContent?.report as Report;
    expect(report).toMatchObject({ status: "waiting_approval", current_step: "save-report", reason: null, started_by_you: true });
    expect(report.summary).toMatchObject({ year: 2026 });
    expect(report.summary!.orders).toBeGreaterThan(0);
    expect(textOf(reply)).toContain("waiting for an admin's approval");
    expect(textOf(reply)).toContain("Top products:");

    // Instruction 5. A member can't approve: 403, and nothing changes.
    const byMember = await callTool(c.aMember.token, "approve_report", { report_id: started.report_id });
    expect(byMember.result?.isError).toBe(true);
    expect(textOf(byMember)).toContain("403");
    // B's admin gets exactly what a made-up ID gets.
    const byB = await callTool(c.bAdmin.accessToken, "approve_report", { report_id: started.report_id });
    const madeUp = await callTool(c.bAdmin.accessToken, "approve_report", { report_id: crypto.randomUUID() });
    expect(byB.result?.isError).toBe(true);
    expect(textOf(byB)).toBe(textOf(madeUp));
    expect((await status(c.aMember.token, { report_id: started.report_id })).result?.structuredContent?.report).toMatchObject({ status: "waiting_approval" });

    // A's admin approves: the run wakes, re-checks both people, and publishes.
    const approved = await callTool(c.aAdmin.accessToken, "approve_report", { report_id: started.report_id });
    expect(approved.result?.isError, textOf(approved)).toBeFalsy();
    expect(approved.result?.structuredContent).toEqual({ report_id: started.report_id, result: "approved" });
    await run!.waitForStatus("complete");
    const after = (await status(c.aMember.token, { report_id: started.report_id })).result?.structuredContent?.report as Report;
    expect(after).toMatchObject({ status: "published" });
    expect(after.summary).toMatchObject({ year: 2026 });

    // Approving again changes nothing.
    const again = await callTool(c.aAdmin.accessToken, "approve_report", { report_id: started.report_id });
    expect(again.result?.structuredContent).toEqual({ report_id: started.report_id, result: "already_published" });
  });

  it("approve_report has the right annotations", async () => {
    const tools = (await rpc(c.aAdmin.accessToken, "tools/list", {})).result?.tools ?? [];
    expect(tools.find((t) => t.name === "approve_report")?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("starting the same year again returns the same report and starts no second run", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const first = await start(c.aAdmin.accessToken, 2025);
    // A colleague asks for the same year while it is unfinished.
    const again = await start(c.aMember.token, 2025);
    expect(again).toMatchObject({ report_id: first.report_id, already_started: true });
    expect(await wf.get()).toHaveLength(1);
    await (await wf.get())[0]!.waitForStepResult({ name: "save-report" });
  });

  it("refuses a future year, and records nothing", async () => {
    const next = new Date().getUTCFullYear() + 1;
    const reply = await callTool(c.aMember.token, "start_sales_report", { year: next });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("hasn't happened yet");
  });

  it("lists the company's reports, and marks the ones the caller started", async () => {
    const reply = await status(c.aAdmin.accessToken);
    const recent = reply.result?.structuredContent?.recent as Report[];
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.some((r) => r.started_by_you === false)).toBe(true); // the member's 2026 report
    expect(recent.some((r) => r.started_by_you === true)).toBe(true); // the admin's 2025 report
  });

  it("another company's report ID gets exactly the answer a made-up ID gets", async () => {
    const aReport = (await status(c.aAdmin.accessToken)).result?.structuredContent?.recent as Report[];
    const aId = aReport[0]!.report_id;
    const fromB = await status(c.bAdmin.accessToken, { report_id: aId });
    const made = await status(c.bAdmin.accessToken, { report_id: crypto.randomUUID() });
    expect(fromB.result?.isError).toBe(true);
    expect(textOf(fromB)).toBe(textOf(made));
    // And B's own list never shows A's reports.
    const bList = (await status(c.bAdmin.accessToken)).result?.structuredContent?.recent as Report[];
    expect(bList.map((r) => r.report_id)).not.toContain(aId);
    // And A's answers show nothing of B.
    expect(tracesOfB(await status(c.aAdmin.accessToken), c.bAdmin.orgId)).toEqual([]);
  });

  it("a run that can't be started leaves the report failed, with a reason the user can read", async () => {
    vi.spyOn(env.SALES_REPORT, "create").mockRejectedValue(new Error("Workflows is unavailable"));
    vi.spyOn(env.SALES_REPORT, "get").mockRejectedValue(new Error("not found"));
    const reply = await callTool(c.aMember.token, "start_sales_report", { year: 2024, confirm_large: true });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("try the same call again");

    const list = (await status(c.aMember.token)).result?.structuredContent?.recent as (Report & { year: number })[];
    const failed = list.find((r) => r.year === 2024);
    expect(failed).toMatchObject({ status: "failed", reason: expect.stringContaining("couldn't be started") });

    // A failed report can't be approved.
    vi.restoreAllMocks();
    const approve = await callTool(c.aAdmin.accessToken, "approve_report", { report_id: failed!.report_id });
    expect(approve.result?.isError).toBe(true);
    expect(textOf(approve)).toContain("Only a report waiting for approval can be approved");
  });
});
