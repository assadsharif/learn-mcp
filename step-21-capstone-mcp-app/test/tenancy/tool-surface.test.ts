// The tool list is what the model reads, so a change to it changes behaviour as
// surely as code does. This pins every tool's name and hints. When a change is
// on purpose, update the table in the same change.
import { beforeAll, describe, expect, it } from "vitest";
import cases from "../../evals/cases.json";
import { WIDGETS } from "../../src/widgets";
import { type Reply, rpc } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

// read: only looks. add: adds something. consequential: overwrites, takes away
// or commits money.
const EXPECTED: Record<string, "read" | "add" | "consequential"> = {
  add_product: "add",
  add_supplier: "add",
  approve_purchase_order: "consequential",
  cancel_purchase_order: "consequential",
  create_purchase_order: "add",
  get_company_settings: "read",
  get_import_status: "read",
  get_product: "read",
  get_purchase_order: "read",
  invite_member: "add",
  list_company_members: "read",
  list_my_companies: "read",
  list_purchase_orders: "read",
  list_suppliers: "read",
  open_reorder_form: "read",
  receive_delivery: "add",
  record_stock_change: "add",
  reject_purchase_order: "consequential",
  remove_member: "consequential",
  set_supplier_price: "consequential",
  show_inventory_dashboard: "read",
  show_stock: "read",
  start_csv_import: "consequential",
  update_company_settings: "consequential",
  update_product: "consequential",
};
// The four screens, and the one tool that opens each.
const SCREENS: Record<string, string> = {
  show_stock: WIDGETS.stockTable.uri,
  open_reorder_form: WIDGETS.reorderForm.uri,
  get_purchase_order: WIDGETS.orderCard.uri,
  show_inventory_dashboard: WIDGETS.dashboard.uri,
};
// The model pays for every description on every request.
const MAX_DESCRIPTION = 1024;

let c: Companies;
let tools: NonNullable<NonNullable<Reply["result"]>["tools"]>;
beforeAll(async () => {
  c = await twoCompanies("surface");
  tools = (await rpc(c.aStaff.accessToken, "tools/list")).result!.tools!;
});

describe("the tool surface", () => {
  it("is exactly the expected tools with the expected hints", () => {
    const kind = (a: Record<string, unknown> = {}) => (a.readOnlyHint ? (a.destructiveHint ? "contradiction" : "read") : a.destructiveHint ? "consequential" : "add");
    expect(Object.fromEntries(tools.map((t) => [t.name, kind(t.annotations)]))).toEqual(EXPECTED);
    expect(tools.every((t) => t.annotations?.openWorldHint === false)).toBe(true);
  });

  it("is the same for a manager as for staff", async () => {
    expect((await rpc(c.aManager.accessToken, "tools/list")).result!.tools).toEqual(tools);
  });

  it("opens each screen from exactly one tool", () => {
    const opens = tools.flatMap((t) => {
      const uri = (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri;
      return uri ? [[t.name, uri]] : [];
    });
    expect(Object.fromEntries(opens)).toEqual(SCREENS);
  });

  it(`has a description of at most ${MAX_DESCRIPTION} characters and an object schema for every tool`, () => {
    expect(tools.filter((t) => !t.description || t.description.length > MAX_DESCRIPTION).map((t) => `${t.name}: ${t.description?.length}`)).toEqual([]);
    expect(tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name)).toEqual([]);
  });

  it("never offers a company or a user as an input", () => {
    const fields = tools.flatMap((t) => Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).map((f) => `${t.name}.${f}`));
    expect(fields.filter((f) => /\.(org|company|tenant|organi[sz]ation|user|member)(_?id)?$/i.test(f))).toEqual([]);
  });

  // A case that names a tool, argument or screen the server doesn't have would
  // mark the model wrong for being right.
  it("has every tool, argument and screen the eval cases expect", () => {
    for (const c of cases) {
      const tool = tools.find((t) => t.name === c.expectedTool);
      expect(tool, c.id).toBeDefined();
      const known = Object.keys((tool!.inputSchema as { properties?: object }).properties ?? {});
      for (const key of Object.keys(c.keyArgs)) expect(known, c.id).toContain(key);
      expect(tool!.annotations?.readOnlyHint === true, c.id).toBe(c.readOnly);
      expect(SCREENS[c.expectedTool] ?? null, c.id).toBe(c.expectedWidget);
    }
  });
});
