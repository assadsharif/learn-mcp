// generate_sales_report as an MCP task (step 14, instructions 3 and 4): the
// tool, tasks/get, tasks/update and tasks/cancel through the real /mcp
// endpoint, with the Workflow running for real (Cloudflare's local Workflows).
//
// What is proven:
//   - an app with Tasks gets a handle at once; tasks/get ends with the very
//     result get_report_status gives;
//   - another company, a teammate and a made-up ID all get the same refusal
//     from tasks/get, tasks/update and tasks/cancel;
//   - the starter or an admin can cancel: the row is cancelled AND the
//     Workflow run is terminated; a plain teammate or a demoted admin can't;
//   - more than 12 months asks first; yes builds it, no cancels it, and a
//     starter removed while it waits has it cancelled with nothing added up;
//   - an app without Tasks (or without forms) gets the two-call fallback;
//   - each row status maps to the right task status.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { StoredReport } from "../../src/report-store";
import { DECLINED, NOT_A_MEMBER } from "../../src/sales-report-workflow";
import { CANCELLED_BY_ADMIN, CANCELLED_BY_USER, SIZE_QUESTION, taskStore, toTask } from "../../src/tasks";
import { inTenantTransaction } from "../../src/tenant";
import { tenantObjectName } from "../../src/tenant-context";
import { callTool, rpc, textOf } from "../mcp";
import { signUp, tokenFor } from "../oauth";
import { putOnPlan, withOwnerDb } from "../owner-db";
import { type Companies, setRole, tracesOfB, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("reporttasks");
  await putOnPlan(c.aAdmin.orgId, "team"); // step 20: these reports use more calls than Free has
});
afterEach(() => vi.restoreAllMocks());

const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const TASKS_AND_FORMS = { ...TASKS, elicitation: { form: {} } };

// The task fields these tests read; a tasks/* reply is flat.
type TaskReply = {
  resultType: string;
  taskId: string;
  status: string;
  statusMessage?: string;
  ttlMs: number | null;
  inputRequests?: Record<string, { method: string; params: { mode: string; message: string; requestedSchema: { required: string[] } } }>;
  result?: { content: { text: string }[]; structuredContent: { report: Record<string, unknown> } };
};
const generate = (token: string, from_month: string, to_month: string, capabilities: object = TASKS_AND_FORMS, more: object = {}) =>
  rpc(token, "tools/call", { name: "generate_sales_report", arguments: { from_month, to_month, ...more } }, "generate_sales_report", capabilities as Record<string, unknown>);
const onTask = (token: string, method: "get" | "update" | "cancel", taskId: string, more: Record<string, unknown> = {}) =>
  rpc(token, `tasks/${method}`, { taskId, ...more }, taskId, TASKS_AND_FORMS);
const get = async (token: string, taskId: string) => {
  const reply = await onTask(token, "get", taskId);
  expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
  return reply.result as unknown as TaskReply;
};
const start = async (token: string, from: string, to: string) => {
  const reply = await generate(token, from, to);
  const task = reply.result as unknown as TaskReply;
  expect(task?.resultType, JSON.stringify(reply)).toBe("task");
  return task;
};
const answer = (content: unknown) => ({ inputResponses: { [SIZE_QUESTION]: content } });
const YES = answer({ action: "accept", content: { confirm: true } });

const rowOf = (taskId: string) =>
  withOwnerDb((db) =>
    inTenantTransaction(db, c.aAdmin.orgId, async (tx) => {
      const id = taskId.replace("rpt-", "");
      const row = (await tx.query("SELECT status, reason, created_by FROM sales_reports WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, id])).rows[0];
      const lines = (await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM sales_report_lines WHERE org_id = $1 AND report_id = $2", [c.aAdmin.orgId, id])).rows[0]!.n;
      return { ...row, lines };
    }),
  );

// Someone who belongs to A for this test only.
async function tempMember(role: "admin" | "member") {
  const { userId } = await signUp(`temp.${crypto.randomUUID().slice(0, 8)}@tenancy.test`);
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), c.aAdmin.orgId, userId, role, new Date().toISOString())
    .run();
  return { userId, token: await tokenFor(userId, c.aAdmin.orgId), principal: tenantObjectName({ orgId: c.aAdmin.orgId, userId }) };
}
const removeFromA = (userId: string) => env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(c.aAdmin.orgId, userId).run();

describe("an app that supports Tasks", () => {
  it("gets a handle at once, and the finished task holds the report get_report_status gives", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const task = await start(c.aMember.token, "2026-01", "2026-03");
    expect(task).toMatchObject({ taskId: expect.stringMatching(/^rpt-[0-9a-f-]{36}$/), status: "working", ttlMs: null });
    expect(await rowOf(task.taskId)).toMatchObject({ created_by: c.aMember.userId });

    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "save-report" });
    const done = await get(c.aMember.token, task.taskId);
    expect(done).toMatchObject({ resultType: "complete", status: "completed" });
    const tool = await callTool(c.aMember.token, "get_report_status", { report_id: task.taskId.replace("rpt-", "") });
    expect(done.result!.structuredContent).toEqual(tool.result?.structuredContent);
    expect(done.result!.content[0]!.text).toBe(textOf(tool));
    expect(done.result!.structuredContent.report).toMatchObject({ status: "waiting_approval", year: null, from_month: "2026-01", to_month: "2026-03" });
    expect(tracesOfB(done, c.bAdmin.orgId)).toEqual([]);

    // Finished: cancelling is acknowledged and changes nothing, and the
    // admin's approval still works.
    expect((await onTask(c.aMember.token, "cancel", task.taskId)).error).toBeUndefined();
    expect(await rowOf(task.taskId)).toMatchObject({ status: "waiting_approval" });
    const approved = await callTool(c.aAdmin.accessToken, "approve_report", { report_id: task.taskId.replace("rpt-", "") });
    expect(approved.result?.isError, textOf(approved)).toBeFalsy();
    await run!.waitForStatus("complete");
    expect(await get(c.aMember.token, task.taskId)).toMatchObject({ status: "completed", result: { structuredContent: { report: { status: "published" } } } });
  });

  it("asking for the same months again returns the same task; a colleague gets no handle to it", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const first = await start(c.aMember.token, "2025-01", "2026-06");
    expect((await start(c.aMember.token, "2025-01", "2026-06")).taskId).toBe(first.taskId);
    const colleague = await generate(c.aAdmin.accessToken, "2025-01", "2026-06");
    expect((colleague.result as unknown as TaskReply).resultType).not.toBe("task");
    expect(colleague.result?.structuredContent).toMatchObject({ already_started: true, report: { started_by_you: false } });
    expect(textOf(colleague)).toContain("A colleague already started this report");
    expect(await wf.get()).toHaveLength(1);
  });

  it("the server says it supports Tasks, and refuses tasks/get from an app that doesn't", async () => {
    const discovered = (await rpc(c.aMember.token, "server/discover", {})).result as unknown as { capabilities: { extensions: object } };
    expect(Object.keys(discovered.capabilities.extensions)).toEqual(expect.arrayContaining(["io.modelcontextprotocol/tasks", "io.modelcontextprotocol/skills"]));
  });
});

describe("who may touch a task", () => {
  it("another company, a teammate and a made-up ID get exactly the same refusal", async () => {
    await using _wf = await introspectWorkflow(env.SALES_REPORT);
    const { taskId } = await start(c.aMember.token, "2025-02", "2026-06");
    const teammate = await tempMember("member");
    const before = await rowOf(taskId);
    for (const method of ["get", "update", "cancel"] as const) {
      const extra = method === "update" ? YES : {};
      const madeUp = await onTask(c.bAdmin.accessToken, method, `rpt-${crypto.randomUUID()}`, extra);
      expect(madeUp.error, method).toMatchObject({ code: -32602, message: "Task not found" });
      expect(await onTask(c.bAdmin.accessToken, method, taskId, extra), `${method} by B`).toEqual(madeUp);
      expect(await onTask(teammate.token, method, taskId, extra), `${method} by a teammate`).toEqual(madeUp);
      expect(await onTask(c.aMember.token, method, "not-a-task", extra), `${method} of nonsense`).toEqual(madeUp);
    }
    // An admin may cancel a colleague's task, but not answer for them.
    expect((await onTask(c.aAdmin.accessToken, "update", taskId, YES)).error).toMatchObject({ message: "Task not found" });
    expect((await rowOf(taskId)).status).toMatch(/queued|running|awaiting_size_confirmation/);
    expect((await rowOf(taskId)).lines).toBe(before.lines);
  });

  it("the starter cancels: the row is cancelled and the Workflow run is terminated", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    // March keeps failing, so the task stays "working" while we cancel it.
    await wf.modifyAll(async (m) => {
      await m.mockStepError({ name: "month-2026-03" }, new Error("Neon is waking up"));
    });
    const { taskId } = await start(c.aMember.token, "2026-02", "2026-05");
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "month-2026-02" });
    expect(await get(c.aMember.token, taskId)).toMatchObject({ status: "working", statusMessage: expect.stringMatching(/^Adding up month [12] of 4/) });

    expect((await onTask(c.aMember.token, "cancel", taskId)).error).toBeUndefined();
    await run!.waitForStatus("terminated");
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", reason: CANCELLED_BY_USER });
    expect(await get(c.aMember.token, taskId)).toMatchObject({ status: "cancelled", statusMessage: CANCELLED_BY_USER });
    // Twice is harmless.
    expect((await onTask(c.aMember.token, "cancel", taskId)).error).toBeUndefined();
  });

  it("an admin cancels a colleague's task; an admin who was demoted can't", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const { taskId } = await start(c.aMember.token, "2025-03", "2026-06");
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "check-size" });

    const demoted = await tempMember("admin");
    await setRole(c.aAdmin.orgId, demoted.userId, "member");
    expect((await onTask(demoted.token, "cancel", taskId)).error).toMatchObject({ message: "Task not found" });
    expect(await rowOf(taskId)).toMatchObject({ status: "awaiting_size_confirmation" });

    expect((await onTask(c.aAdmin.accessToken, "cancel", taskId)).error).toBeUndefined();
    await run!.waitForStatus("terminated");
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", reason: CANCELLED_BY_ADMIN, lines: 0 });
  });

  it("a cancel whose terminate fails still stops the report", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const { taskId } = await start(c.aMember.token, "2025-04", "2026-06");
    await (await wf.get())[0]!.waitForStepResult({ name: "check-size" });
    vi.spyOn(env.SALES_REPORT, "get").mockRejectedValue(new Error("Workflows is unavailable"));
    expect((await onTask(c.aMember.token, "cancel", taskId)).error).toBeUndefined();
    vi.restoreAllMocks();
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled" });
  });
});

describe("a report of more than 12 months", () => {
  it("asks with a form that states the size; yes builds it", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    // An argument can't answer for the user when the app can show the form.
    const reply = await generate(c.aMember.token, "2025-04", "2026-09", TASKS_AND_FORMS, { confirm_large: true });
    const { taskId } = reply.result as unknown as TaskReply;
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "check-size" });

    const asking = await get(c.aMember.token, taskId);
    expect(asking.status).toBe("input_required");
    expect(Object.keys(asking.inputRequests!)).toEqual([SIZE_QUESTION]);
    const question = asking.inputRequests![SIZE_QUESTION]!;
    expect(question).toMatchObject({ method: "elicitation/create", params: { mode: "form", requestedSchema: { required: ["confirm"] } } });
    expect(question.params.message).toMatch(/covers 18 months \(April 2025 to September 2026\) and about [1-9]\d* order\(s\)/);

    // An answer that doesn't fit the form is refused, and the task still waits.
    for (const bad of [{ action: "accept" }, { action: "accept", content: { confirm: "yes" } }, { confirm: true }]) {
      expect((await onTask(c.aMember.token, "update", taskId, answer(bad))).error, JSON.stringify(bad)).toMatchObject({ code: -32602 });
    }
    expect(await rowOf(taskId)).toMatchObject({ status: "awaiting_size_confirmation", lines: 0 });

    const yes = await onTask(c.aMember.token, "update", taskId, YES);
    expect(yes.error, JSON.stringify(yes.error)).toBeUndefined();
    await run!.waitForStepResult({ name: "save-report" });
    const done = await get(c.aMember.token, taskId);
    expect(done.status).toBe("completed");
    expect((done.result!.structuredContent.report.summary as { months: unknown[] }).months).toHaveLength(18);
  });

  it.each([
    ["unticked", { action: "accept", content: { confirm: false } }, "2025-05"],
    ["declined", { action: "decline" }, "2025-06"],
    ["closed", { action: "cancel" }, "2025-07"],
  ])("no (%s) cancels it, terminates the run and adds up nothing", async (_how, response, from) => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const { taskId } = await start(c.aMember.token, from, "2026-09");
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "check-size" });
    expect((await onTask(c.aMember.token, "update", taskId, answer(response))).error).toBeUndefined();
    await run!.waitForStatus("terminated");
    expect(await get(c.aMember.token, taskId)).toMatchObject({ status: "cancelled", statusMessage: DECLINED });
    expect(await rowOf(taskId)).toMatchObject({ lines: 0 });
  });

  it("the starter was removed while it waited: their answer cancels it, and nothing is added up", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const starter = await tempMember("member");
    const { taskId } = await start(starter.token, "2025-04", "2026-08");
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "check-size" });
    expect((await get(starter.token, taskId)).status).toBe("input_required");

    await removeFromA(starter.userId);
    // Through /mcp they don't get in at all any more (403, before any task code).
    await expect(onTask(starter.token, "update", taskId, YES)).rejects.toThrow(/403/);
    // An answer already past that door when they were removed reaches the
    // store, which asks the database again.
    expect(await taskStore.update(taskId, YES.inputResponses as never, { principal: starter.principal })).toBe(true);
    await run!.waitForStatus("terminated");
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", reason: NOT_A_MEMBER, lines: 0 });
  });
});

describe("an app without Tasks", () => {
  it("gets the report_id way, and the same report", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const reply = await callTool(c.aMember.token, "generate_sales_report", { from_month: "2026-04", to_month: "2026-06" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({ already_started: false, report: { status: "queued", from_month: "2026-04", to_month: "2026-06" } });
    expect(textOf(reply)).toContain("get_report_status");
    await (await wf.get())[0]!.waitForStepResult({ name: "save-report" });
    const report_id = (reply.result?.structuredContent?.report as { report_id: string }).report_id;
    expect((await callTool(c.aMember.token, "get_report_status", { report_id })).result?.structuredContent?.report).toMatchObject({ status: "waiting_approval", summary: { year: null } });
  });

  it.each([
    ["no Tasks", {}, "2024-06"],
    ["Tasks but no forms", TASKS, "2024-07"],
  ])("more than 12 months with %s: refused first, built once the user has said yes", async (_what, capabilities, from) => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const refused = await generate(c.aMember.token, from, "2026-01", capabilities);
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toContain("confirm_large");
    expect(await wf.get()).toHaveLength(0);

    const started = await generate(c.aMember.token, from, "2026-01", capabilities, { confirm_large: true });
    expect(started.result?.isError, textOf(started)).toBeFalsy();
    const [run] = await wf.get();
    await run!.waitForStepResult({ name: "save-report" });
  });

  it("refuses a range over 24 months, in the future, or backwards, and starts nothing", async () => {
    await using wf = await introspectWorkflow(env.SALES_REPORT);
    const next = String(new Date().getUTCFullYear() + 1);
    for (const [from, to, why] of [
      ["2024-01", "2026-01", "at most 24"],
      ["2026-01", `${next}-01`, "hasn't happened yet"],
      ["2026-05", "2026-04", "is after"],
    ] as const) {
      for (const capabilities of [{}, TASKS_AND_FORMS]) {
        const reply = await generate(c.aMember.token, from, to, capabilities, { confirm_large: true });
        expect(reply.result?.isError, `${from} ${to}`).toBe(true);
        expect(textOf(reply)).toContain(why);
      }
    }
    expect(await wf.get()).toHaveLength(0);
  });

  it("tasks/get is refused when the app didn't declare Tasks", async () => {
    // The SDK answers a missing capability with HTTP 400, so rpc's 200 check fails.
    await expect(rpc(c.aMember.token, "tasks/get", { taskId: "rpt-x" }, "rpt-x")).rejects.toThrow();
  });
});

describe("each row status as a task status", () => {
  const summary = { year: null, revenue: "1.00", orders: 1, units: 1, months: [{ month: 4, year_month: "2025-04", revenue: "1.00", orders: 1 }], topProducts: [], topCustomers: [] };
  const row = (r: Partial<StoredReport>): StoredReport => ({
    report_id: "6d1c2b3a-4e5f-4a7b-8c9d-0e1f2a3b4c5d",
    year: null,
    from_month: "2025-04",
    to_month: "2026-09",
    status: "queued",
    current_step: null,
    reason: null,
    started_by_you: true,
    created_at: "2026-12-19T00:00:00Z",
    updated_at: "2026-12-19T00:00:01Z",
    summary: null,
    approx_orders: null,
    ...r,
  });
  it.each<[string, StoredReport, string | undefined, string, string | RegExp]>([
    ["queued", row({}), "queued", "working", "Starting the report."],
    ["running a month", row({ status: "running", current_step: "month-2025-07" }), "running", "working", "Adding up month 4 of 18 (July 2025)."],
    ["running the totals", row({ status: "running", current_step: "totals" }), "running", "working", "Adding the months together."],
    ["running, but the run has died", row({ status: "running", current_step: "totals" }), "errored", "failed", /couldn't build/],
    ["awaiting_size_confirmation", row({ status: "awaiting_size_confirmation", approx_orders: 40 }), undefined, "input_required", /confirm the size/],
    ["waiting_approval", row({ status: "waiting_approval", summary }), undefined, "completed", "The report is ready."],
    ["published", row({ status: "published", summary }), undefined, "completed", "The report is ready."],
    ["refused before it was built", row({ status: "refused", reason: "Left." }), undefined, "cancelled", "Left."],
    ["refused at the approval: the figures exist, so it stays completed", row({ status: "refused", reason: "Left.", summary }), undefined, "completed", "The report is ready."],
    ["expired: the figures exist, so it stays completed", row({ status: "expired", reason: "Late.", summary }), undefined, "completed", "The report is ready."],
    ["failed", row({ status: "failed", reason: "Broke." }), undefined, "failed", "Broke."],
    ["cancelled", row({ status: "cancelled", reason: "No." }), undefined, "cancelled", "No."],
  ])("%s", (_what, report, runStatus, status, message) => {
    const task = toTask(report, runStatus);
    expect(task.status).toBe(status);
    expect(task.statusMessage).toEqual(typeof message === "string" ? message : expect.stringMatching(message));
    expect(task.taskId).toBe(`rpt-${report.report_id}`);
  });
});
