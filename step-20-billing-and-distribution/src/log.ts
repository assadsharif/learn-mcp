// What the server writes to its logs (Workers logs when deployed).
//
// The rule from book lesson 19.10: a log line holds the company, the tool,
// the outcome and an error code. Never rows, never SQL, never connection
// strings. A Postgres error object breaks that rule if you log it whole:
// its `detail` can quote a row ("Failing row contains (...)", "Key
// (org_id, email)=(...) already exists"), and some messages quote SQL. So we
// log only its SQLSTATE code (for example 42501, 23505), which says WHAT
// went wrong without saying anything about the data.

// A short, data-free code for any error: the SQLSTATE of a Postgres error,
// a Node-style code such as ECONNREFUSED for a network error, else "unknown".
export function errorCode(err: unknown): string {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "unknown";
}

export interface LogEvent {
  event: string;
  tool?: string;
  orgId?: string;
  // Step 18: who and which request, as IDs only (never a name or an email),
  // so one request can be followed from the tool call into a queue consumer
  // or a Workflow run. requestId is the one in the tenant envelope.
  userId?: string;
  requestId?: string;
  // Step 18: how long a tool call took, in milliseconds. In a Worker the clock
  // moves only across I/O, so this is time spent waiting, not CPU time.
  durationMs?: number;
  // Where a company's queries went (db_route): the tier and the binding
  // NAME, never a connection string.
  tier?: string;
  binding?: string;
  // A Durable Object's name (step 11): org:<orgId>:user:<userId>, so the line
  // still starts from the company. IDs only, never draft contents.
  object?: string;
  // How many things an event touched (for example draft lines cleared).
  count?: number;
  // A bulk import (step 12): its ID and how many queue messages it became.
  // Never anything from the file.
  importId?: string;
  batches?: number;
  // A sales report (step 13): its ID and the Workflow step, never figures or
  // names from the report.
  reportId?: string;
  step?: string;
  // An admin approved a report they started themselves (allowed, recorded).
  selfApproved?: boolean;
  // Step 20: a company's plan (free, pro or team), never its billing details.
  plan?: string;
  outcome: string;
  code?: string;
  // Step 18: for a tool call that didn't succeed, a short kind such as
  // forbidden or db_error (never the error message, which can quote data).
  errorType?: string;
}

// One JSON line per event, so logs can be searched by field. Only the fields
// named in LogEvent can ever be written.
export function logEvent(e: LogEvent): void {
  const line = JSON.stringify({
    event: e.event,
    ...(e.tool ? { tool: e.tool } : {}),
    ...(e.orgId ? { orgId: e.orgId } : {}),
    ...(e.userId ? { userId: e.userId } : {}),
    ...(e.requestId ? { requestId: e.requestId } : {}),
    ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
    ...(e.tier ? { tier: e.tier } : {}),
    ...(e.binding ? { binding: e.binding } : {}),
    ...(e.object ? { object: e.object } : {}),
    ...(e.count !== undefined ? { count: e.count } : {}),
    ...(e.importId ? { importId: e.importId } : {}),
    ...(e.batches !== undefined ? { batches: e.batches } : {}),
    ...(e.reportId ? { reportId: e.reportId } : {}),
    ...(e.step ? { step: e.step } : {}),
    ...(e.selfApproved !== undefined ? { selfApproved: e.selfApproved } : {}),
    outcome: e.outcome,
    ...(e.code ? { code: e.code } : {}),
    ...(e.errorType ? { errorType: e.errorType } : {}),
    at: new Date().toISOString(),
  });
  if (e.outcome === "ok") console.log(line);
  else console.error(line);
}

// A tool's database call failed.
export function logDbFailure(tool: string, orgId: string, err: unknown): void {
  logEvent({ event: "tool_failed", tool, orgId, outcome: "db_error", code: errorCode(err) });
}

// For the Node scripts (migrate, check-role, seed), which print to your own
// terminal. Same rule: an error that came from Postgres or the network (it
// has a code) is shown as its code only, because its message and detail can
// quote rows or SQL. An error without a code is one of our own messages
// (for example "doesn't look like a company ID"), written to be shown.
export function safeErrorText(err: unknown): string {
  const code = errorCode(err);
  if (code !== "unknown") return `failed with error code ${code} (look it up under "PostgreSQL Error Codes" in the PostgreSQL docs)`;
  return err instanceof Error ? err.message : "failed with an unknown error";
}
