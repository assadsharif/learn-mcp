// Step 16, risk R10: every tool call that reaches its handler leaves one audit
// row for its company. The row holds who, which tool, when, the outcome and a
// code, and never the arguments. Company B's view never shows company A's rows.
import { beforeAll, describe, expect, it } from "vitest";
import { inTenantTransaction } from "../../src/tenant";
import { callTool } from "../mcp";
import { withOwnerDb } from "../owner-db";
import { type Companies, twoCompanies } from "./companies";

const MARKER = "marker-audit-7319";
let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("audit");
  // A call whose argument carries a marker: the marker must never reach the audit row.
  await callTool(c.aAdmin.accessToken, "find_products", { description: `${MARKER} oil for frying`, limit: 3 });
  await callTool(c.aAdmin.accessToken, "list_recent_events", { limit: 5 });
});

async function rowsFor(orgId: string) {
  let rows: { tool: string; outcome: string; code: string; user_id: string; org_id: string }[] = [];
  await withOwnerDb((db) =>
    inTenantTransaction(db, orgId, async (tx) => {
      rows = (await tx.query<{ tool: string; outcome: string; code: string; user_id: string; org_id: string }>("SELECT tool, outcome, code, user_id, org_id FROM audit_events ORDER BY audit_id")).rows;
    }),
  );
  return rows;
}

describe("the audit trail (R10)", () => {
  it("each tool call leaves one row for its company, with the tool and the outcome", async () => {
    const rows = await rowsFor(c.aAdmin.orgId);
    const tools = rows.map((r) => r.tool);
    expect(tools).toContain("find_products");
    expect(tools).toContain("list_recent_events");
    expect(rows.every((r) => r.org_id === c.aAdmin.orgId)).toBe(true);
    expect(rows.find((r) => r.tool === "find_products")?.outcome).toBe("ok");
  });

  it("a refused call is recorded as refused", async () => {
    // A member asking to change settings is refused inside the handler (403), so it IS audited.
    await callTool(c.aMember.token, "update_company_settings", { sales_threshold: 1000 });
    const rows = await rowsFor(c.aAdmin.orgId);
    expect(rows.some((r) => r.tool === "update_company_settings" && r.outcome === "refused")).toBe(true);
  });

  it("no argument value appears in any audit row", async () => {
    const rows = await rowsFor(c.aAdmin.orgId);
    expect(JSON.stringify(rows)).not.toContain(MARKER);
  });

  it("company B's view shows none of company A's rows", async () => {
    const rows = await rowsFor(c.bAdmin.orgId);
    expect(rows.some((r) => r.org_id === c.aAdmin.orgId)).toBe(false);
  });
});
