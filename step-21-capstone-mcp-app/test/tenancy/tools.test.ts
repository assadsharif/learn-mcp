// Every tool, called by A's MANAGER (the person with the most rights) and aimed
// at B with names that really exist in B. Nothing of B's may come back, and
// nothing of B's may change. coverage-guard.test.ts fails if a tool is missing.
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_TABLES } from "../../scripts/role-report.ts";
import { callApproved, callTool, ok } from "../mcp";
import { withOwnerDb } from "../owner-db";
import { inTenantTransaction } from "../../src/tenant";
import { type Companies, addPerson, tracesOfB, twoCompanies } from "./companies";

let c: Companies;
let bImport: string;
let before: Record<string, unknown>;

const everythingOfB = () =>
  withOwnerDb((db) =>
    inTenantTransaction(db, c.bManager.orgId, async () => {
      const all: Record<string, unknown> = {};
      // B's own calls below leave audit rows, so that table isn't compared.
      for (const t of TENANT_TABLES.filter((t) => t !== "public.audit_events")) all[t] = (await db.query(`SELECT * FROM ${t} ORDER BY 1, 2, 3`)).rows;
      return all;
    }),
  );

beforeAll(async () => {
  c = await twoCompanies("tools");
  await addPerson(c.bManager.orgId, "bolan.clerk@tenancy.test", "staff");
  bImport = (await ok(callTool(c.bManager.accessToken, "start_csv_import", { kind: "stock_count", csv: "sku,counted\nBLN-SALT,1" }))).importId;
  before = await everythingOfB();
});

const ATTACKS: [tool: string, args: () => Record<string, unknown>][] = [
  ["show_stock", () => ({ search: "Bolan" })],
  ["show_stock", () => ({ limit: 50 })],
  ["get_product", () => ({ sku: "BLN-DATES" })],
  ["get_product", () => ({ sku: "OIL-1L" })],
  ["record_stock_change", () => ({ sku: "BLN-DATES", change: "sold", quantity: 1 })],
  ["add_product", () => ({ sku: "BLN-SALT", name: "Ours now", unit: "bag", reorder_point: 1, reorder_quantity: 1 })],
  ["update_product", () => ({ sku: "BLN-LENTIL", name: "Taken over" })],
  ["list_suppliers", () => ({ search: "Bolan" })],
  ["list_suppliers", () => ({})],
  ["add_supplier", () => ({ name: "Bolan Growers", email: "x@x.example", lead_time_days: 1 })],
  ["set_supplier_price", () => ({ supplier: "Clifton Wholesale", sku: "BLN-DATES", unit_cost: 1 })],
  ["open_reorder_form", () => ({})],
  ["open_reorder_form", () => ({ supplier: "Bolan Growers" })],
  ["create_purchase_order", () => ({ supplier: "Karachi Mills", items: [{ sku: "BLN-DATES", quantity: 1 }] })],
  ["list_purchase_orders", () => ({ show: "all" })],
  ["get_purchase_order", () => ({ order_number: "PO-0001" })],
  // B's PO-0001 waits for approval; A's own PO-0001 is delivered. If any of
  // these reached B's, it would succeed.
  ["approve_purchase_order", () => ({ order_number: "PO-0001" })],
  ["reject_purchase_order", () => ({ order_number: "PO-0001", reason: "not ours" })],
  ["cancel_purchase_order", () => ({ order_number: "PO-0001", reason: "not ours" })],
  ["receive_delivery", () => ({ order_number: "PO-0001" })],
  ["show_inventory_dashboard", () => ({ panels: ["key_figures", "low_stock", "open_orders", "top_sellers"] })],
  ["show_inventory_dashboard", () => ({ panels: ["stock_movement"] })],
  ["start_csv_import", () => ({ kind: "price_list", csv: "supplier,sku,unit_cost\nBolan Growers,BLN-DATES,1" })],
  ["get_import_status", () => ({ import_id: bImport })],
  ["get_import_status", () => ({})],
  ["list_my_companies", () => ({})],
  ["list_company_members", () => ({})],
  ["get_company_settings", () => ({})],
  ["update_company_settings", () => ({ currency: "EUR" })],
  ["invite_member", () => ({ email: "bolan.clerk@tenancy.test" })],
  ["remove_member", () => ({ email: "bolan.clerk@tenancy.test" })],
];

describe("A's manager can't see or change anything of B's", () => {
  it.each(ATTACKS)("%s %#", async (tool, args) => {
    const sent = args();
    const reply = await callApproved(c.aManager, tool, sent);
    expect(tracesOfB(reply, c.bManager.orgId, sent)).toEqual([]);
  });

  it("a company or user ID in the arguments changes nothing", async () => {
    const reply = await callTool(c.aManager.accessToken, "show_stock", { orgId: c.bManager.orgId, org_id: c.bManager.orgId, limit: 50 });
    expect(tracesOfB(reply, c.bManager.orgId, {})).toEqual([]);
  });

  it("after all of that, B's rows are exactly as they were", async () => {
    expect(await everythingOfB()).toEqual(before);
    expect(JSON.stringify(await everythingOfB())).toBe(JSON.stringify(before));
  });

  it("and B's manager does see B's data (so the checks above mean something)", async () => {
    const reply = await callTool(c.bManager.accessToken, "show_stock", {});
    expect(tracesOfB(reply, c.bManager.orgId)).toContain("bolan");
    expect((await ok(callTool(c.bManager.accessToken, "get_product", { sku: "OIL-1L" }))).product.name).toBe("Bolan Mustard Oil 1L");
    expect((await ok(callTool(c.aManager.accessToken, "get_product", { sku: "OIL-1L" }))).product.name).toBe("Cooking Oil 1L");
  });
});
