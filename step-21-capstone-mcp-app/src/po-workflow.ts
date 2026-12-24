// The purchase-order Workflow: one run per order, from "please approve" to
// "delivered". It does the parts that wait: days for a manager, weeks for a
// lorry.
//
// THE ORDER IN NEON IS THE TRUTH, and this run only follows it. The tools
// change the order first and then send the run a "changed" event. The event
// carries nothing: it only wakes the run early, which then reads the order
// again. So a lost or forged event can't approve anything; at worst the run
// notices at its next daily look.
//
// While it waits (step.waitForEvent) the run is asleep: no Worker, no CPU, no
// database connection. A finished step's answer is saved by Cloudflare, so a
// crash or a redeploy carries on from the first unfinished step. A step can run
// more than once, so each one only makes guarded changes ("if the status is
// still approved") and a repeat changes nothing.
//
// AUTHORITY AT RUN TIME. Right before the order is placed, in the same step, the
// approver's role is read again. If they were removed or demoted since pressing
// Approve, the order isn't placed: it goes back to waiting, with the reason in
// its history.
//
// "Placed" means the app now counts the order as on its way. The app sends no
// email to suppliers, and says so everywhere: the person sends the order.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig, env } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forEnvelope } from "./db";
import { errorCode, logEvent } from "./log";
import { canApprove, currentRole } from "./member-role";
import { PO_NUMBER_PATTERN, type PoStatus, approverOf, expire, lockOrder, place, remind, remindersSent, voidApproval } from "./purchase-orders";
import { readSettings } from "./settings";
import { TenantEnvelopeSchema } from "./tenant-context";

export const ParamsSchema = z.object({ tenant: TenantEnvelopeSchema, orderNumber: z.string().regex(PO_NUMBER_PATTERN) });
export type PoParams = z.infer<typeof ParamsSchema>;

export const CHANGED = "order-changed";
export const APPROVAL_DAYS = 14;
export const MAX_REMINDERS = 3;
const DAY = 24 * 60 * 60;
// Cloudflare lets a run wait at most a year for an event, so a very long lead
// time is waited in parts.
const LONGEST_SLEEP = 300 * DAY;
// A bound on how often one run may look, so a bug can never loop for ever.
export const MAX_LOOKS = 60;

export const APPROVER_LEFT = "The person who approved it is no longer a manager, so it needs a new approval.";
export const NOBODY_APPROVED = `Nobody approved it within ${APPROVAL_DAYS} days.`;

// Five more tries if Neon doesn't answer, waiting 10 s, 20 s, 40 s...
export const DB_STEP: WorkflowStepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

// What one look at the order found, and how long to sleep before the next one.
// `sleep` null means the run is over.
export type Look = { status: PoStatus | "missing"; sleep: number | null };

export class PurchaseOrderWorkflow extends WorkflowEntrypoint<Env, PoParams> {
  async run(event: WorkflowEvent<PoParams>, step: WorkflowStep): Promise<{ status: Look["status"] | "stopped" }> {
    const parsed = ParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("This order run was started with bad parameters.");
    const p = parsed.data;
    for (let i = 1; i <= MAX_LOOKS; i++) {
      const look = await step.do(`look-${i}`, DB_STEP, () => lookAt(p, event.instanceId));
      logEvent({ event: "po_step", orgId: p.tenant.orgId, requestId: p.tenant.requestId, poNumber: p.orderNumber, step: `look-${i}`, outcome: look.status });
      if (look.sleep === null) return { status: look.status };
      // Throws only when the time is up, which here just means "look again".
      await step.waitForEvent(`wait-${i}`, { type: CHANGED, timeout: `${look.sleep} seconds` }).catch(() => null);
    }
    return { status: "stopped" };
  }
}

// Reads the order and does whatever is due, in one transaction.
export async function lookAt(p: PoParams, runId: string, now = new Date()): Promise<Look> {
  return forEnvelope(p.tenant, async (db, orgId): Promise<Look> => {
    const o = await lockOrder(db, orgId, p.orderNumber);
    // Not this company's order, or not the order this run was made for.
    if (!o || o.runId !== runId) return { status: "missing", sleep: null };

    if (o.status === "approved") {
      const approver = await approverOf(db, orgId, o);
      if (approver === null || !canApprove(await currentRole(approver, orgId))) {
        await voidApproval(db, orgId, o, APPROVER_LEFT);
        return { status: "pending_approval", sleep: DAY };
      }
      await place(db, orgId, o);
      return { status: "ordered", sleep: 1 }; // the next look works out the due date
    }

    if (o.status === "pending_approval") {
      if (now.getTime() - o.createdAt.getTime() < APPROVAL_DAYS * DAY * 1000) return { status: o.status, sleep: DAY };
      await expire(db, orgId, o, NOBODY_APPROVED);
      return { status: "expired", sleep: null };
    }

    if (o.status === "ordered" && o.dueOn) {
      // Reminders come when it is `reminderDays` late, then every
      // `reminderDays`, three at most. After that the order simply stays open,
      // shown as overdue, until someone records the delivery or cancels it.
      const { reminderDays } = await readSettings(db, orgId);
      const sent = await remindersSent(db, orgId, o);
      if (sent >= MAX_REMINDERS) return { status: o.status, sleep: null };
      const nextAt = new Date(`${o.dueOn}T00:00:00Z`).getTime() + (sent + 1) * reminderDays * DAY * 1000;
      if (now.getTime() < nextAt) return { status: o.status, sleep: Math.min(LONGEST_SLEEP, Math.ceil((nextAt - now.getTime()) / 1000)) };
      await remind(db, orgId, o, `Not delivered yet; it was due on ${o.dueOn}.`);
      return sent + 1 >= MAX_REMINDERS ? { status: o.status, sleep: null } : { status: o.status, sleep: reminderDays * DAY };
    }

    return { status: o.status, sleep: null }; // delivered, rejected, cancelled or expired
  });
}

// --- For the tools ----------------------------------------------------------------

// Starts the order's run, or wakes it if it is already there. Called after every
// change, so a run that couldn't be started when the order was made is started
// the next time someone touches the order. False: it couldn't be reached now.
export async function wakeRun(p: PoParams, runId: string): Promise<boolean> {
  const line = { event: "po_run", orgId: p.tenant.orgId, requestId: p.tenant.requestId, poNumber: p.orderNumber };
  try {
    const run = await env.PO_WORKFLOW.get(runId).catch(() => null);
    if (run) {
      const { status } = await run.status();
      // A run that used up its retries starts again; one that finished has
      // nothing left to do for this order.
      if (status === "errored" || status === "terminated") await run.restart();
      else if (status !== "complete") await run.sendEvent({ type: CHANGED, payload: {} });
    } else {
      await env.PO_WORKFLOW.create({ id: runId, params: p });
    }
    logEvent({ ...line, outcome: "ok" });
    return true;
  } catch (err) {
    logEvent({ ...line, outcome: "error", code: errorCode(err) });
    return false;
  }
}
