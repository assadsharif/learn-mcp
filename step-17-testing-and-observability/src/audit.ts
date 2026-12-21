// The audit trail (step 16, risk R10): one row per tool call, written by the
// server, not by the model. The row holds who (company and user), which tool,
// when, the outcome and an error code. It never holds the arguments, a row's
// data or a secret, so the record can't leak what a tool was asked to do.
import { forTenant } from "./db";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { errorCode, logEvent } from "./log";
import { span } from "./trace";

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

type ToolResult = {
  isError?: boolean;
  resultType?: string;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
};

// Step 17: a short kind for a refused call, read from the server's own reply
// (never copied into the log: only the kind is).
export function refusedKind(result: ToolResult): string {
  const text = result.content?.find((c) => c.type === "text")?.text ?? "";
  if (text.includes("(403)")) return "forbidden";
  if (text.includes("(429)")) return "rate_limited";
  if (result.structuredContent?.confirmation_required === true) return "confirmation_required";
  if (result.structuredContent?.confirmed === false) return "not_confirmed";
  return "tool_error";
}

// Step 17: the one structured log line per tool call. IDs, the tool's name,
// the time it took and the outcome. Never the arguments or the reply.
function logToolCall(ctx: HandlerContext, tool: string, startedAt: number, outcome: string, errorType?: string): void {
  const { orgId, userId, requestId } = tenantOf(ctx);
  logEvent({ event: "tool_call", tool, orgId, userId, requestId, durationMs: Date.now() - startedAt, outcome, ...(errorType ? { errorType } : {}) });
}

// Wraps a tool's handler: records the outcome after it runs, in the audit
// table and in one log line, inside a trace span named after the tool. The
// context is the last argument, whether or not the tool takes input.
export function audited(tool: string, handler: (...args: unknown[]) => Promise<ToolResult>) {
  return async (...args: unknown[]) => {
    const ctx = args[args.length - 1] as HandlerContext;
    const startedAt = Date.now();
    let result: ToolResult;
    try {
      result = await span(`tool ${tool}`, { "mcp.tool": tool, "stockroom.request_id": tenantOf(ctx).requestId }, () => handler(...args));
    } catch (err) {
      logToolCall(ctx, tool, startedAt, "error", errorCode(err));
      await recordAudit(ctx, tool, "error", errorCode(err));
      throw err;
    }
    if (result.isError) logToolCall(ctx, tool, startedAt, "refused", refusedKind(result));
    else logToolCall(ctx, tool, startedAt, result.resultType === "input_required" ? "input_required" : "ok");
    await recordAudit(ctx, tool, result.isError ? "refused" : "ok");
    return result;
  };
}
