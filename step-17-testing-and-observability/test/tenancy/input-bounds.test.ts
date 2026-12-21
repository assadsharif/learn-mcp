// Step 16, instruction 6 (risk R6): oversized input is refused before the tool
// runs. Every case sends one value just over its limit and expects a refusal,
// and one control at the limit that must succeed, so a tool that refuses
// everything cannot pass.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, textOf, type Reply } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("bounds");
});

// The SDK refuses a schema violation either as a JSON-RPC error or as an
// error result. Both count as a refusal; a normal result does not.
function refused(reply: Reply): boolean {
  return reply.error !== undefined || reply.result?.isError === true;
}

function succeeded(reply: Reply): boolean {
  return reply.error === undefined && reply.result?.isError !== true;
}

describe("oversized input is refused before the tool runs (R6)", () => {
  it("control: a description of exactly 300 characters is accepted", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "find_products", { description: "a".repeat(300), limit: 5 });
    expect(succeeded(reply)).toBe(true);
  });

  it("find_products refuses a description of 301 characters", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "find_products", { description: "a".repeat(301), limit: 5 });
    expect(refused(reply)).toBe(true);
    expect(JSON.stringify(reply)).toMatch(/300|at most/);
  });

  it("find_products refuses a limit above its maximum", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "find_products", { description: "oil for frying", limit: 10_000 });
    expect(refused(reply)).toBe(true);
  });

  it("control: list_recent_events accepts its maximum limit of 50", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 50 });
    expect(succeeded(reply)).toBe(true);
  });

  it("list_recent_events refuses a limit of 51", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 51 });
    expect(refused(reply)).toBe(true);
  });

  it("list_orders refuses a limit of 10,000", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "list_orders", { limit: 10_000 });
    expect(refused(reply)).toBe(true);
  });

  it("refused input never reaches the tool: no catalog text comes back", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "find_products", { description: "a".repeat(301), limit: 5 });
    expect(textOf(reply)).not.toMatch(/catalog data|No product in the company/);
  });
});
