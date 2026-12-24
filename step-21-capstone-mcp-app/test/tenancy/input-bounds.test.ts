// Input that is too big or the wrong shape is refused before a tool runs. Each
// refusal has a control that must succeed, so a tool that refuses everything
// can't pass.
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_CSV_BYTES } from "../../src/csv-import";
import { type Reply, callTool } from "../mcp";
import { rowsOf } from "../owner-db";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("bounds");
});
const refused = (r: Reply) => r.error !== undefined || r.result?.isError === true;
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ sku: `X-${i}`, quantity: 1 }));

describe("input bounds", () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["show_stock", { limit: 50 }, { limit: 51 }],
    ["show_stock", { search: "a".repeat(100) }, { search: "a".repeat(101) }],
    ["record_stock_change", { sku: "OIL-1L", change: "sold", quantity: 1 }, { sku: "OIL-1L", change: "sold", quantity: -1 }],
    ["record_stock_change", { sku: "OIL-1L", change: "counted", quantity: 0 }, { sku: "OIL-1L", change: "sold", quantity: 0 }],
    ["record_stock_change", { sku: "SUGAR-1KG", change: "returned", quantity: 1 }, { sku: "SUGAR-1KG", change: "stolen", quantity: 1 }],
    ["get_product", { sku: "oil-1l" }, { sku: "OIL-1L'; DROP TABLE products; --" }],
    ["show_inventory_dashboard", { panels: ["key_figures"] }, { panels: ["key_figures", "key_figures"] }],
    ["list_purchase_orders", { show: "overdue" }, { show: "everything" }],
  ])("%s accepts %j and refuses %j", async (tool, good, bad) => {
    expect(refused(await callTool(c.aManager.accessToken, tool, good))).toBe(false);
    expect(refused(await callTool(c.aManager.accessToken, tool, bad))).toBe(true);
  });

  it("refuses an order that is too long, repeats a product or has a silly quantity, and creates none", async () => {
    const order = (list: unknown) => callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items: list });
    for (const bad of [[], items(51), [{ sku: "OIL-1L", quantity: 1 }, { sku: "oil-1l", quantity: 2 }], [{ sku: "OIL-1L", quantity: 1.5 }], [{ sku: "OIL-1L", quantity: 100_001 }]]) {
      expect(refused(await order(bad)), JSON.stringify(bad).slice(0, 80)).toBe(true);
    }
    expect(await rowsOf(c.aManager.orgId, "SELECT 1 FROM purchase_orders WHERE org_id = $1")).toHaveLength(3);
  });

  it("refuses a CSV over the size limit", async () => {
    expect(refused(await callTool(c.aManager.accessToken, "start_csv_import", { kind: "stock_count", csv: "x".repeat(MAX_CSV_BYTES + 1) }))).toBe(true);
  });
});
