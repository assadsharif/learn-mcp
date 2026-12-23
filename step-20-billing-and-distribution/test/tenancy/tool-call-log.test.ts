// Step 18, instruction 5: one structured log line per tool call, and the
// requestId that lets one request be followed into the queue and the Workflow.
//
// The line holds IDs, the tool's name, the time it took and the outcome.
// Never the arguments, the reply, a name or an email: a marker argument
// proves the arguments stay out.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IMPORT_HEADER, ImportMessageSchema } from "../../src/imports";
import { ReportParamsSchema } from "../../src/sales-report-workflow";
import { callTool, textOf } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

const MARKER = "marker-toolcall-5521";
type Line = Record<string, unknown>;

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("toolcalllog");
});
afterEach(() => vi.restoreAllMocks());

// Every JSON line written while fn runs (ok lines go to console.log, the rest
// to console.error), and the raw text, to search for anything that leaked.
async function capture(fn: () => Promise<unknown>): Promise<{ lines: Line[]; raw: string }> {
  const out: string[] = [];
  const keep = (...args: unknown[]) => void out.push(args.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  await fn();
  vi.restoreAllMocks();
  const lines = out.flatMap((s) => {
    try {
      const v: unknown = JSON.parse(s);
      return v && typeof v === "object" ? [v as Line] : [];
    } catch {
      return [];
    }
  });
  return { lines, raw: out.join("\n") };
}
const toolCalls = (lines: Line[]) => lines.filter((l) => l.event === "tool_call");

describe("the tool_call log line", () => {
  it("is written exactly once per call, with the IDs, the time and the outcome, and nothing from the arguments", async () => {
    const { lines, raw } = await capture(() => callTool(c.aAdmin.accessToken, "find_products", { description: `${MARKER} oil for frying`, limit: 3 }));
    const calls = toolCalls(lines);
    expect(calls).toHaveLength(1);
    const [line] = calls;
    expect(line).toMatchObject({ event: "tool_call", tool: "find_products", orgId: c.aAdmin.orgId, userId: c.aAdmin.userId, outcome: "ok" });
    expect(line!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof line!.durationMs).toBe("number");
    expect(line!.durationMs as number).toBeGreaterThanOrEqual(0);
    expect(line).not.toHaveProperty("errorType");
    // Only these keys, so nothing else can creep in.
    expect(Object.keys(line!).sort()).toEqual(["at", "durationMs", "event", "orgId", "outcome", "requestId", "tool", "userId"]);
    // The marker argument appears in no log line at all, nor the caller's email.
    expect(raw).not.toContain(MARKER);
    expect(raw).not.toContain(c.aAdmin.email);
  });

  it("a refused call logs outcome refused and a short errorType, and no reply text", async () => {
    const { lines, raw } = await capture(async () => {
      const reply = await callTool(c.aMember.token, "invite_member", { email: `${MARKER}@example.test`, role: "member" });
      expect(textOf(reply)).toContain("403");
    });
    const calls = toolCalls(lines);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tool: "invite_member", orgId: c.aAdmin.orgId, outcome: "refused", errorType: "forbidden" });
    expect(raw).not.toContain(MARKER);
    expect(raw).not.toContain("Forbidden (403)");
  });

  it("two calls get two different requestIds", async () => {
    const { lines } = await capture(async () => {
      await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 1 });
      await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 1 });
    });
    const ids = toolCalls(lines).map((l) => l.requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("one request can be followed into background work", () => {
  it("every queued import message carries the same requestId as the tool_call line", async () => {
    const sendBatch = vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async () => ({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }));
    const csv = [IMPORT_HEADER.join(","), `TCL-1,2025-01-15,buy@ayeshatraders.example,Cooking Oil 1L,2`].join("\n");
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(" ")));
    const reply = await callTool(c.aAdmin.accessToken, "bulk_import_orders", { csv });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const line = out.map((s) => JSON.parse(s) as Line).find((l) => l.event === "tool_call");
    const messages = sendBatch.mock.calls.flatMap(([batch]) => [...batch].map((m) => ImportMessageSchema.parse(m.body)));
    expect(messages.length).toBeGreaterThan(0);
    for (const m of messages) expect(m.tenant).toEqual({ orgId: c.aAdmin.orgId, userId: c.aAdmin.userId, requestId: line!.requestId });
  });

  it("the Workflow run's params carry the same requestId as the tool_call line", async () => {
    const create = vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (o) => ({ id: o?.id ?? "x" }) as unknown as WorkflowInstance);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(" ")));
    const reply = await callTool(c.aMember.token, "start_sales_report", { year: 2024, confirm_large: true });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const line = out.map((s) => JSON.parse(s) as Line).find((l) => l.event === "tool_call");
    expect(create).toHaveBeenCalledTimes(1);
    const params = ReportParamsSchema.parse(create.mock.calls[0]![0]!.params);
    expect(params.tenant).toEqual({ orgId: c.aAdmin.orgId, userId: c.aMember.userId, requestId: line!.requestId });
    // The start log line carries it too.
    expect(out.map((s) => JSON.parse(s) as Line).find((l) => l.event === "report_started")?.requestId).toBe(line!.requestId);
  });
});
