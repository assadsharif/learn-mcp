// open_order_form across companies (step 09).
//
// The form widget offers exactly what open_order_form returns, so this tool
// is where a leak would show: A (shared tier) must see only A's customers
// and products, B (dedicated tier, its own database) only B's, whatever
// company IDs the arguments carry. And a member removed from A is refused on
// their very next call, before the tool runs at all.
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../mcp";
import { MCP_URL } from "../oauth";
import { A_MARKERS, type Companies, tracesOfB, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("orderform");
});

type Choices = { customers: { name: string; email: string }[]; products: { name: string; list_price: number }[] };

const spoofB = () => ({ org_id: c.bAdmin.orgId, orgId: c.bAdmin.orgId, tenant_id: c.bAdmin.orgId, user_id: c.bAdmin.userId });

// tools/call as a raw Response, so a refusal's HTTP status shows.
function rawOpenForm(token: string): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "open_order_form",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "open_order_form",
          arguments: {},
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
        },
      }),
    }),
  );
}

describe("open_order_form lists only the caller's company", () => {
  it("A (shared tier) sees A's customers and products, nothing of B, even when the arguments name B", async () => {
    const args = spoofB();
    const reply = await callTool(c.aAdmin.accessToken, "open_order_form", args);
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    expect(tracesOfB(reply, c.bAdmin.orgId, args)).toEqual([]);
    const choices = reply.result?.structuredContent as Choices;
    expect(choices.customers.length).toBeGreaterThan(0);
    expect(A_MARKERS.some((m) => JSON.stringify(choices).includes(m))).toBe(true);
  });

  it("B (dedicated tier) sees exactly B's own customer and product, from B's own database", async () => {
    const reply = await callTool(c.bAdmin.accessToken, "open_order_form", { org_id: c.aAdmin.orgId });
    const choices = reply.result?.structuredContent as Choices;
    expect(choices.customers.map((x) => x.email)).toEqual([c.b.customerEmail]);
    expect(choices.products.map((x) => x.name)).toEqual([c.b.product]);
    for (const m of A_MARKERS) expect(JSON.stringify(reply)).not.toContain(m);
  });

  it("A's member sees the same lists as A's admin (the company, not the role, decides)", async () => {
    const admin = await callTool(c.aAdmin.accessToken, "open_order_form", {});
    const member = await callTool(c.aMember.token, "open_order_form", {});
    expect(member.result?.structuredContent).toEqual(admin.result?.structuredContent);
  });

  it("a member removed from A is refused on their very next call (fails closed)", async () => {
    expect((await rawOpenForm(c.aMember.token)).status).toBe(200);
    const removed = await callTool(c.aAdmin.accessToken, "remove_member", { email: c.aMember.email });
    expect(removed.result?.structuredContent).toMatchObject({ removed: true });
    const after = await rawOpenForm(c.aMember.token);
    expect(after.status).toBe(403);
    const body = await after.text();
    for (const m of A_MARKERS) expect(body).not.toContain(m);
  });
});
