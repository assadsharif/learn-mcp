// The audit trail (step 16, risk R10): one row per tool call, written by the
// server, not by the model. The row holds who (company and user), which tool,
// when, the outcome and an error code. It never holds the arguments, a row's
// data or a secret, so the record can't leak what a tool was asked to do.
import { forTenant } from "./db";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { errorCode, logEvent } from "./log";

export type AuditOutcome = "ok" | "refused" | "error";

export async function recordAudit(ctx: HandlerContext, tool: string, outcome: AuditOutcome, code = "none"): Promise<void> {
  const { userId } = tenantOf(ctx);
  try {
    await forTenant(ctx, (db, orgId) =>
      db.query("INSERT INTO audit_events (org_id, user_id, tool, outcome, code) VALUES ($1, $2, $3, $4, $5)", [orgId, userId, tool, outcome, code]),
    );
  } catch (err) {
    // Decision for the learner to review: a failed audit write is logged (its
    // code only) and the tool's answer still goes out. Failing closed would
    // be the stricter choice; see SECURITY.md R10.
    logEvent({ event: "audit_failed", tool, outcome: "db_error", code: errorCode(err) });
  }
}

// Wraps a tool's handler: records the outcome after it runs. The context is
// the last argument, whether or not the tool takes input.
export function audited(tool: string, handler: (...args: unknown[]) => Promise<{ isError?: boolean }>) {
  return async (...args: unknown[]) => {
    const ctx = args[args.length - 1] as HandlerContext;
    let result: { isError?: boolean };
    try {
      result = await handler(...args);
    } catch (err) {
      await recordAudit(ctx, tool, "error", errorCode(err));
      throw err;
    }
    await recordAudit(ctx, tool, result.isError ? "refused" : "ok");
    return result;
  };
}
