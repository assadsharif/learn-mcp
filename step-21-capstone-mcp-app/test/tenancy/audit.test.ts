// Every tool call that reaches its handler leaves one row in audit_events:
// which company, person and tool, when, and how it ended. Never what was asked.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../mcp";
import { rowsOf } from "../owner-db";
import { type Companies, twoCompanies } from "./companies";

const MARKER = "marker-audit-7319";
let c: Companies;
type Row = { org_id: string; user_id: string; tool: string; outcome: string };
const rows = (orgId: string) => rowsOf<Row>(orgId, "SELECT * FROM audit_events WHERE org_id = $1 ORDER BY audit_id");

beforeAll(async () => {
  c = await twoCompanies("audit");
  await callTool(c.aManager.accessToken, "show_stock", { search: MARKER });
  await callTool(c.aStaff.accessToken, "record_stock_change", { sku: "OIL-1L", change: "sold", quantity: 1, note: MARKER });
  await callTool(c.aStaff.accessToken, "approve_purchase_order", { order_number: "PO-0003" });
  await callTool(c.aManager.accessToken, "approve_purchase_order", { order_number: "PO-0003" });
  await callTool(c.aManager.accessToken, "get_product", { sku: "NOT-THERE" });
});

describe("the audit trail", () => {
  it("has one row per call, with the person, the tool and how it ended", async () => {
    expect((await rows(c.aManager.orgId)).map((r) => [r.user_id, r.tool, r.outcome])).toEqual([
      [c.aManager.userId, "show_stock", "ok"],
      [c.aStaff.userId, "record_stock_change", "ok"],
      [c.aStaff.userId, "approve_purchase_order", "refused"],
      [c.aManager.userId, "approve_purchase_order", "asked"],
      [c.aManager.userId, "get_product", "refused"],
    ]);
  });

  it("holds nothing the person typed", async () => {
    expect(JSON.stringify(await rows(c.aManager.orgId))).not.toContain(MARKER);
  });

  it("belongs to one company: B sees none of it", async () => {
    expect(await rows(c.bManager.orgId)).toEqual([]);
  });
});
