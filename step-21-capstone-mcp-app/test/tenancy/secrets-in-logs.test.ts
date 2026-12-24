// Secrets and connection strings never reach
// a log line or a tool result. The test captures everything the server writes
// to the console while it runs tools (including a failing call), then checks
// that no secret value, no bearer token and no connection string appears.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;
const written: string[] = [];

beforeAll(async () => {
  c = await twoCompanies("secrets");
});
beforeEach(() => {
  for (const stream of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => {
        written.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
      });
  }
});

describe("secrets and connection strings stay out of logs and results", () => {
  it("tool calls, including a failing one, write no secret, token or connection string", async () => {
    const results: string[] = [];
    results.push(JSON.stringify(await callTool(c.aManager.accessToken, "show_stock", { search: "oil" })));
    // A call that fails on purpose, so the error path is logged too.
    results.push(JSON.stringify(await callTool(c.aManager.accessToken, "get_import_status", { import_id: "00000000-0000-4000-8000-000000000000" })));
    results.push(JSON.stringify(await callTool(c.aManager.accessToken, "approve_purchase_order", { order_number: "PO-0003" })));

    const secrets = [env.BETTER_AUTH_SECRET, env.REQUEST_STATE_KEY].filter((v): v is string => typeof v === "string" && v.length >= 16);
    expect(secrets.length).toBe(2);

    const everything = [...written, ...results].join("\n");
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(everything).not.toContain(c.aManager.accessToken);
    expect(everything).not.toMatch(/postgres(ql)?:\/\//i);
    expect(everything).not.toMatch(/password=/i);
  });

  it("the log lines that were written are the fixed fields only (control: logging really ran)", () => {
    expect(written.length).toBeGreaterThan(0);
    for (const line of written.filter((l) => l.startsWith("{"))) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(parsed).every((k) => ["event", "tool", "orgId", "userId", "requestId", "durationMs", "tier", "binding", "count", "importId", "poNumber", "step", "selfApproved", "outcome", "code", "errorType", "at"].includes(k))).toBe(true);
    }
  });
});
