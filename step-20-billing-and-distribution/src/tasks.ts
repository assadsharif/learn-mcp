// MCP Tasks (step 14): the generate_sales_report job as a task the app can
// watch, answer and cancel, served through the SDK's own TasksExtension.
//
// What the SDK does for us: it answers tasks/get, tasks/update and
// tasks/cancel, checks that the app declared the extension, and turns "no
// such task" into one fixed error ("Task not found").
//
// What we still decide, here: WHERE tasks live (WorkflowTaskStore) and WHO
// may touch one. Tasks live nowhere new. A task IS a step 13 report:
//
//   taskId           the Workflow run's ID, rpt-<report_id>
//   status, result   the report's row in Neon, the source of truth
//   the work         the Workflow run
//
// so there is nothing to keep in this Worker's memory, which wouldn't survive
// between requests anyway (the SDK's InMemoryTaskStore can't be used here).
//
// WHY SDK 2.6.0. The Tasks extension isn't in the 2.4.0 release this step was
// copied with; it is in @modelcontextprotocol/server 2.6.0. The agents package
// (0.35.0) still asks for exactly 2.4.0, so package.json has an "overrides"
// entry that gives agents our 2.6.0 copy: one SDK in the Worker, not two.
// Remove the override once agents asks for 2.6.0 or later itself.
//
// GOVERNANCE. The store gets no request context, only the task ID and a
// "principal": who is asking. Ours is org:<orgId>:user:<userId>, built from
// the verified token, so every query runs for that company under row-level
// security (forEnvelope), and:
//   get, update   only the person who started the task
//   cancel        that person, or an admin of the company (role read now)
// Everyone else, in any company, gets exactly the answer a made-up ID gets.
import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import {
  type CreateTaskParams,
  type DetailedTask,
  type InputResponses,
  type Task,
  type TaskAccess,
  type TaskStore,
  TasksExtension,
} from "@modelcontextprotocol/server/ext/tasks";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forEnvelope } from "./db";
import { errorCode, logDbFailure, logEvent } from "./log";
import { currentRole } from "./member-role";
import { PLAN_IDS, type PlanId } from "./plans";
import { chargeReport } from "./report-charge";
import { notEnoughCalls } from "./report-cost";
import { MONTH_PATTERN } from "./report-range";
import { liveRunStatus, startReport } from "./report-start";
import { type StoredReport, cancelReport, readReports, reportIdOf, runIdOf } from "./report-store";
import { progressMessage, rangeOf, reportResult, sizeQuestion } from "./report-text";
import { DECLINED, GAVE_UP, NOT_A_MEMBER, SIZE_EVENT } from "./sales-report-workflow";
import { type TenantEnvelope, parseTenantObjectName, tenantObjectName, tenantOf } from "./tenant-context";

// How often an app should ask again. Reports are kept for good, so a task
// never expires: ttlMs null.
const POLL_MS = 5_000;
const TTL_MS = null;

// The one question a task can ask, and its name in inputRequests.
export const SIZE_QUESTION = "confirm-size";
export const CANCELLED_BY_USER = "Cancelled by the person who started it.";
export const CANCELLED_BY_ADMIN = "Cancelled by an admin of the company.";

// What generate_sales_report hands to create().
const CreateContextSchema = z.object({
  requestId: z.uuid(),
  from: z.string().regex(MONTH_PATTERN),
  to: z.string().regex(MONTH_PATTERN),
  sizeConfirmed: z.boolean(),
  plan: z.enum(PLAN_IDS),
});
export type CreateContext = z.infer<typeof CreateContextSchema>;

// A colleague already has an unfinished report for these months. Their task
// is theirs, so the caller gets no handle; the tool tells them about it.
export class StartedByColleague extends Error {
  readonly report: StoredReport;
  constructor(report: StoredReport) {
    super("A colleague already started this report.");
    this.report = report;
  }
}
export class ReportNotStarted extends Error {}

// A report's row as the task the app sees. `runStatus` is the Workflow run's
// live state, asked for only while the row says the work is going on.
// `plan` is only for the size question, which says what the report costs.
export function toTask(r: StoredReport, runStatus?: string, plan?: PlanId): DetailedTask {
  const base = { taskId: runIdOf(r.report_id), createdAt: r.created_at, lastUpdatedAt: r.updated_at, ttlMs: TTL_MS, pollIntervalMs: POLL_MS };
  // Built and saved: completed, and it stays completed whatever an admin
  // decides later, because a finished task may never change its status. The
  // approval's outcome is in the result, and in get_report_status.
  if (r.summary) return { ...base, status: "completed", statusMessage: "The report is ready.", result: reportResult(r) };

  const failed = (message: string): DetailedTask => ({ ...base, status: "failed", statusMessage: message, error: { code: ProtocolErrorCode.InternalError, message } });
  switch (r.status) {
    case "queued":
    case "running":
      // The run died without getting to write why (a platform failure).
      if (runStatus === "errored" || runStatus === "terminated") return failed(GAVE_UP);
      return { ...base, status: "working", statusMessage: progressMessage(r) };
    case "awaiting_size_confirmation":
      return {
        ...base,
        status: "input_required",
        statusMessage: "Waiting for you to confirm the size of this report.",
        inputRequests: {
          [SIZE_QUESTION]: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: sizeQuestion(r, plan),
              requestedSchema: {
                type: "object",
                properties: { confirm: { type: "boolean", title: "Yes, build this report", description: "Leave off to cancel it.", default: false } },
                required: ["confirm"],
              },
            },
          },
        },
      };
    case "refused":
    case "expired":
    case "cancelled":
      return { ...base, status: "cancelled", ...(r.reason ? { statusMessage: r.reason } : {}) };
    default:
      return failed(r.reason ?? GAVE_UP);
  }
}

// The answer to the question: an elicitation result (accept, decline or
// cancel). True for yes, false for no. Closing the form without answering
// counts as no: nothing big runs without a clear yes.
const AnswerSchema = z.union([
  z.object({ action: z.literal("accept"), content: z.object({ confirm: z.boolean() }) }).transform((a) => a.content.confirm),
  z.object({ action: z.enum(["decline", "cancel"]) }).transform(() => false),
]);

type Who = { orgId: string; userId: string };
const whoIs = (access?: TaskAccess): Who | undefined => (access?.principal ? parseTenantObjectName(access.principal) : undefined);

class WorkflowTaskStore implements TaskStore {
  async create({ principal, context }: CreateTaskParams): Promise<Task> {
    const who = whoIs(principal ? { principal } : undefined);
    if (!who) throw new Error("A task needs a verified person.");
    const { requestId, from, to, sizeConfirmed, plan } = CreateContextSchema.parse(context);
    const tenant: TenantEnvelope = { ...who, requestId };
    const started = await startReport((fn) => forEnvelope(tenant, fn), tenant, { from, to }, sizeConfirmed, plan);
    if (!started.ok) throw new ReportNotStarted(started.message);
    if (started.recorded.createdBy !== who.userId) throw new StartedByColleague(started.report);
    // The handle is the task without its result or question: tasks/get gives those.
    const { taskId, status, statusMessage, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs } = toTask(started.report);
    return { taskId, status, statusMessage, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs };
  }

  async get(taskId: string, access?: TaskAccess): Promise<DetailedTask | undefined> {
    const who = whoIs(access);
    const report = await this.#find(taskId, who);
    if (!who || !report?.started_by_you) return undefined;
    if (report.status === "awaiting_size_confirmation") return toTask(report, undefined, await this.#plan(who));
    const building = report.status === "queued" || report.status === "running";
    return toTask(report, building ? await liveRunStatus(report.report_id) : undefined);
  }

  async cancel(taskId: string, access?: TaskAccess): Promise<boolean> {
    const who = whoIs(access);
    const report = await this.#find(taskId, who);
    if (!who || !report) return false;
    // Their role now, from the database, not from the token.
    const role = await currentRole(who.userId, who.orgId);
    if (role === null || (!report.started_by_you && role !== "admin")) return false;
    await this.#stop(who, report, report.started_by_you ? CANCELLED_BY_USER : CANCELLED_BY_ADMIN);
    return true;
  }

  async update(taskId: string, inputResponses: InputResponses, access?: TaskAccess): Promise<boolean> {
    const who = whoIs(access);
    const report = await this.#find(taskId, who);
    if (!who || !report?.started_by_you) return false;
    // Not asking anything (any more), or an answer to something else: the
    // extension's rule is to acknowledge and change nothing.
    if (report.status !== "awaiting_size_confirmation" || !Object.hasOwn(inputResponses, SIZE_QUESTION)) return true;
    const answer = AnswerSchema.safeParse(inputResponses[SIZE_QUESTION]);
    if (!answer.success) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses["${SIZE_QUESTION}"] must be an elicitation result with "confirm" true or false.`);
    }

    // Are they still in the company? (The run asks again before it goes on.)
    if ((await currentRole(who.userId, who.orgId)) === null) {
      await this.#stop(who, report, NOT_A_MEMBER);
      return true;
    }
    if (!answer.data) {
      await this.#stop(who, report, DECLINED);
      return true;
    }
    // Step 20: a yes takes the report's calls from the month's allowance. The
    // report's ID is the key, so sending the same yes twice charges once.
    const range = rangeOf(report);
    const charged = await chargeReport(who.orgId, await this.#plan(who), report.report_id, range);
    if (!charged.ok) {
      await this.#stop(who, report, notEnoughCalls(range, charged.limit - charged.used));
      return true;
    }
    const line = { event: "task_size_confirmed", orgId: who.orgId, reportId: report.report_id };
    try {
      await (await env.SALES_REPORT.get(taskId)).sendEvent({ type: SIZE_EVENT, payload: { confirmed: true } });
    } catch (err) {
      logEvent({ ...line, outcome: "workflow_error", code: errorCode(err) });
      throw new ProtocolError(ProtocolErrorCode.InternalError, "Your answer couldn't be delivered to the report's job. Wait a moment and send it again; that is safe.");
    }
    logEvent({ ...line, outcome: "ok" });
    return true;
  }

  // The report behind a task ID, in the asker's own company, or undefined.
  // Another company's ID and a made-up one take the same path: one query
  // that finds nothing. The Workflow is never looked up for either.
  async #find(taskId: string, who: Who | undefined): Promise<StoredReport | undefined> {
    const reportId = reportIdOf(taskId);
    if (!who || !reportId) return undefined;
    const found = await this.#db(who, (tenant) => forEnvelope(tenant, (db, orgId) => readReports(db, orgId, who.userId, reportId)));
    return found[0];
  }

  // The company's plan now (step 20), read as that company.
  #plan(who: Who): Promise<PlanId> {
    return this.#db(who, (tenant) => forEnvelope(tenant, async (_db, _orgId, plan) => plan));
  }

  // Neon first, then the run. Once marked cancelled, the report can't move on
  // even if the terminate fails: each step's guarded update finds it
  // cancelled and ends the run. The other way round, a database failure after
  // the terminate would leave a report "running" for ever. A report that is
  // already built or stopped is left alone, so cancelling twice is safe.
  async #stop(who: Who, report: StoredReport, reason: string): Promise<void> {
    const cancelled = await this.#db(who, (tenant) => forEnvelope(tenant, (db, orgId) => cancelReport(db, orgId, report.report_id, reason)));
    if (!cancelled) return;
    const line = { event: "task_cancelled", orgId: who.orgId, reportId: report.report_id };
    try {
      await (await env.SALES_REPORT.get(runIdOf(report.report_id))).terminate();
      logEvent({ ...line, outcome: "ok" });
    } catch (err) {
      logEvent({ ...line, outcome: "terminate_failed", code: errorCode(err) });
    }
  }

  // A database error must not reach the app: its message can quote a row.
  async #db<T>(who: Who, run: (tenant: TenantEnvelope) => Promise<T>): Promise<T> {
    try {
      return await run({ ...who, requestId: crypto.randomUUID() });
    } catch (err) {
      logDbFailure("tasks", who.orgId, err);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The sales database didn't answer. Nothing was changed. Wait a moment and try again.");
    }
  }
}

// Who is asking, from the verified token. The SDK's default would be the app's
// client ID, which every user of the same app shares.
const principal = (ctx: ServerContext): string => tenantObjectName(tenantOf(ctx));

// Created once, like the skills extension: it holds no request's data.
export const taskStore: TaskStore = new WorkflowTaskStore();
export const tasks = new TasksExtension(taskStore, { principal, defaultTtlMs: TTL_MS, defaultPollIntervalMs: POLL_MS });
