// Logs hold the company, the tool, the outcome and an error code: never
// rows, SQL or connection strings (book lesson 19.10, rule 6). A Postgres
// error can quote a row in its `detail` and SQL in its message, so we feed
// one that does and check none of it reaches the log line.
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorCode, logDbFailure } from "../../src/log.ts";

afterEach(() => vi.restoreAllMocks());

// Shaped like what pg throws for a row-level security refusal.
function pgError(): Error {
  return Object.assign(new Error(`new row violates row-level security policy for table "orders" near SELECT * FROM orders`), {
    code: "42501",
    detail: "Failing row contains (org_bravo, 7, BRAVO-SECRET-ORDER, 2026-01-01, 3).",
    where: "postgres://stockroom_app:hunter2@ep-example.neon.tech/neondb",
  });
}

describe("logDbFailure", () => {
  it("writes one JSON line with the company, tool, outcome and SQLSTATE only", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    logDbFailure("compare_designs", "org_alpha", pgError());
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({ event: "tool_failed", tool: "compare_designs", orgId: "org_alpha", outcome: "db_error", code: "42501" });
    for (const secret of ["BRAVO-SECRET-ORDER", "org_bravo", "Failing row", "SELECT", "hunter2", "postgres://"]) {
      expect(line).not.toContain(secret);
    }
  });

  it("keeps only a code-shaped code, so an odd error object can't smuggle text in", () => {
    expect(errorCode(pgError())).toBe("42501");
    expect(errorCode(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("ECONNREFUSED");
    expect(errorCode({ code: "Failing row contains (secret)" })).toBe("unknown");
    expect(errorCode("a string")).toBe("unknown");
    expect(errorCode(null)).toBe("unknown");
  });
});
