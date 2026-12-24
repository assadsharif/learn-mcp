// What staff may and may not do, and that a change of role counts at once.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, listTools, ok, textOf } from "../mcp";
import { type Companies, addPerson, removePerson, setRole, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("roles");
});

const MANAGER_ONLY: [string, Record<string, unknown>][] = [
  ["list_company_members", {}],
  ["update_company_settings", { currency: "USD" }],
  ["invite_member", { email: "x@example.test" }],
  ["remove_member", { email: "x@example.test" }],
  ["add_product", { sku: "NEW-1", name: "New", unit: "piece", reorder_point: 1, reorder_quantity: 1 }],
  ["update_product", { sku: "OIL-1L", reorder_point: 1 }],
  ["add_supplier", { name: "New Supplier", email: "x@example.test", lead_time_days: 1 }],
  ["set_supplier_price", { supplier: "Karachi Mills", sku: "OIL-1L", unit_cost: 1 }],
  ["approve_purchase_order", { order_number: "PO-0003" }],
  ["reject_purchase_order", { order_number: "PO-0003", reason: "because" }],
  ["cancel_purchase_order", { order_number: "PO-0003", reason: "because" }],
  ["start_csv_import", { kind: "price_list", csv: "supplier,sku,unit_cost\nKarachi Mills,OIL-1L,1" }],
];

describe("staff", () => {
  it.each(MANAGER_ONLY)("can't use %s: refused before any approval is asked for", async (tool, args) => {
    const reply = await callTool(c.aStaff.accessToken, tool, args);
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Forbidden (403)");
    expect(reply.result?.structuredContent?.confirm_token).toBeUndefined();
  });

  it("can do the daily work: look, record a sale, ask for an order, import a count", async () => {
    const t = c.aStaff.accessToken;
    await ok(callTool(t, "show_stock"));
    await ok(callTool(t, "record_stock_change", { sku: "TEA-250G", change: "sold", quantity: 1 }));
    await ok(callTool(t, "create_purchase_order", { supplier: "Karachi Mills", items: [{ sku: "SUGAR-1KG", quantity: 5 }] }));
    await ok(callTool(t, "start_csv_import", { kind: "stock_count", csv: "sku,counted\nTEA-250G,3" }));
    expect((await ok(callTool(t, "get_purchase_order", { order_number: "PO-0003" }))).youMay).toEqual([]);
  });
});

describe("a role is read again on every request", () => {
  it("a promotion and a demotion count on the very next call", async () => {
    const p = await addPerson(c.aManager.orgId, "a-changes.roles@tenancy.test", "staff");
    const members = async () => (await callTool(p.accessToken, "list_company_members")).result?.isError ?? false;
    expect(await members()).toBe(true);
    await setRole(p, "manager");
    expect(await members()).toBe(false);
    await setRole(p, "staff");
    expect(await members()).toBe(true);
  });

  it("someone removed is refused on the very next request, though their token hasn't expired", async () => {
    const p = await addPerson(c.aManager.orgId, "a-leaves.roles@tenancy.test", "manager");
    expect((await listTools(p.accessToken)).status).toBe(200);
    await removePerson(p);
    expect((await listTools(p.accessToken)).status).toBe(403);
  });

  it.each(["owner", "admin", "member", "manager,staff", ""])("the unknown role %j is refused, never guessed at", async (role) => {
    const p = await addPerson(c.aManager.orgId, `a-odd-${role.length}${role.slice(0, 3).replace(",", "")}.roles@tenancy.test`, "staff");
    await setRole(p, role);
    expect((await listTools(p.accessToken)).status).toBe(403);
  });
});
