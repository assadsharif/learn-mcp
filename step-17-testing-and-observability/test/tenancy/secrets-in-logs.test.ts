// Step 16, instruction 6 (risk R7): secrets and connection strings never reach
// a log line or a tool result. The test captures everything the server writes
// to the console while it runs tools (including a failing call), then checks
// that no secret value, no bearer token and no connection string appears.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;
const written: string[] = [];
const spies: ReturnType<typeof vi.spyOn>[] = [];

beforeAll(async () => {
  c = await twoCompanies("secrets");
  for (const stream of ["log", "error", "warn", "info"] as const) {
    spies.push(
      vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
        written.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
      }),
    );
  }
});

afterAll(() => {
  for (const s of spies) s.mockRestore();
});

describe("secrets and connection strings stay out of logs and results (R7)", () => {
  it("tool calls, including a failing one, write no secret, token or connection string", async () => {
    const results: string[] = [];
    results.push(JSON.stringify(await callTool(c.aAdmin.accessToken, "find_products", { description: "oil for frying", limit: 3 })));
    // A call that fails on purpose, so the error path is logged too.
    results.push(JSON.stringify(await callTool(c.aAdmin.accessToken, "get_import_status", { import_id: "00000000-0000-4000-8000-000000000000" })));
    results.push(JSON.stringify(await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 5 })));

    const secrets = [env.BETTER_AUTH_SECRET, env.REQUEST_STATE_KEY, env.CURSOR_SECRET].filter((v): v is string => typeof v === "string" && v.length >= 16);
    expect(secrets.length).toBe(3); // step 17 added CURSOR_SECRET

    const everything = [...written, ...results].join("\n");
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(everything).not.toContain(c.aAdmin.accessToken);
    expect(everything).not.toMatch(/postgres(ql)?:\/\//i);
    expect(everything).not.toMatch(/password=/i);
  });

  it("the log lines that were written are the fixed fields only (control: logging really ran)", () => {
    expect(written.length).toBeGreaterThan(0);
    for (const line of written.filter((l) => l.startsWith("{"))) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      // Step 17 added userId and requestId (IDs only), durationMs and errorType
      // (a short kind, never a message) for the tool_call line.
      expect(Object.keys(parsed).every((k) => ["event", "tool", "orgId", "userId", "requestId", "durationMs", "errorType", "tier", "binding", "object", "count", "importId", "batches", "reportId", "step", "selfApproved", "outcome", "code", "at"].includes(k))).toBe(true);
    }
  });
});
