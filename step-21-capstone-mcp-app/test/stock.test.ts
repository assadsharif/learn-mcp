// The stock tools: the level is the sum of the changes, it never goes below
// zero, and two people working at once can't lose a change.
import { beforeAll, describe, expect, it } from "vitest";
import { callApproved, callTool, ok, textOf } from "./mcp";
import { rowsOf } from "./owner-db";
import { type Companies, twoCompanies } from "./tenancy/companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("stock");
});
const change = (args: Record<string, unknown>) => callTool(c.aStaff.accessToken, "record_stock_change", args);
const product = async (sku: string) => (await ok(callTool(c.aStaff.accessToken, "get_product", { sku }))).product;
const newProduct = (sku: string, reorder_point = 5) => ok(callTool(c.aManager.accessToken, "add_product", { sku, name: `Test ${sku}`, unit: "piece", reorder_point, reorder_quantity: 10 }));

describe("record_stock_change", () => {
  it("adds and takes away, and a count sets the level to what is on the shelf", async () => {
    await newProduct("T-ONE");
    expect(await ok(change({ sku: "T-ONE", change: "counted", quantity: 10 }))).toMatchObject({ before: 0, after: 10 });
    expect(await ok(change({ sku: "t-one", change: "sold", quantity: 3 }))).toMatchObject({ before: 10, after: 7 });
    expect(await ok(change({ sku: "T-ONE", change: "returned", quantity: 1 }))).toMatchObject({ after: 8 });
    expect(await ok(change({ sku: "T-ONE", change: "damaged", quantity: 2 }))).toMatchObject({ after: 6 });
    expect(await ok(change({ sku: "T-ONE", change: "counted", quantity: 4 }))).toMatchObject({ before: 6, after: 4 });
    expect((await product("T-ONE")).onHand).toBe(4);
    expect((await rowsOf<{ q: number }>(c.aManager.orgId, "SELECT quantity AS q FROM stock_movements m JOIN products p USING (org_id, product_id) WHERE org_id = $1 AND sku = 'T-ONE' ORDER BY movement_id")).map((r) => r.q)).toEqual([10, -3, 1, -2, -2]);
  });

  it("refuses to go below zero, and says how many there are", async () => {
    await newProduct("T-TWO");
    await ok(change({ sku: "T-TWO", change: "counted", quantity: 2 }));
    const reply = await change({ sku: "T-TWO", change: "sold", quantity: 3 });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Only 2 of T-TWO in stock");
    expect((await product("T-TWO")).onHand).toBe(2);
  });

  it("two people selling the last ones at the same moment: one gets them, the other is refused", async () => {
    await newProduct("T-RACE");
    await ok(change({ sku: "T-RACE", change: "counted", quantity: 5 }));
    const replies = await Promise.all(Array.from({ length: 4 }, () => change({ sku: "T-RACE", change: "sold", quantity: 2 })));
    expect(replies.filter((r) => !r.result?.isError)).toHaveLength(2);
    expect((await product("T-RACE")).onHand).toBe(1);
  });

  it("the same request sent twice is recorded once; its key can't be used for something else", async () => {
    await newProduct("T-KEY");
    await ok(change({ sku: "T-KEY", change: "counted", quantity: 9 }));
    const sale = { sku: "T-KEY", change: "sold", quantity: 1, request_key: "sale-0001" };
    expect(await ok(change(sale))).toMatchObject({ after: 8, repeated: false });
    expect(await ok(change(sale))).toMatchObject({ after: 8, repeated: true });
    expect(textOf(await change({ ...sale, quantity: 2 }))).toContain("already used for a different change");
    expect((await product("T-KEY")).onHand).toBe(8);
  });

  it("an unknown code is refused with what to do next", async () => {
    expect(textOf(await change({ sku: "NOPE", change: "sold", quantity: 1 }))).toContain("Find the right code with show_stock");
  });
});

describe("show_stock", () => {
  it("says out, low or ok by the reorder point, most urgent first", async () => {
    for (const [sku, level] of [["Z-OUT", 0], ["Z-LOW", 5], ["Z-OK", 6]] as const) {
      await newProduct(sku);
      if (level) await ok(change({ sku, change: "counted", quantity: level }));
    }
    const list = (args: object) => ok(callTool(c.aStaff.accessToken, "show_stock", { search: "Test Z-", ...args }));
    expect((await list({})).products.map((p: any) => [p.sku, p.status])).toEqual([["Z-OUT", "out"], ["Z-LOW", "low"], ["Z-OK", "ok"]]);
    expect((await list({ show: "low_or_out" })).total).toBe(2);
    expect((await list({ show: "out" })).products.map((p: any) => p.sku)).toEqual(["Z-OUT"]);
  });

  it("the sample companies never show less than nothing in stock", async () => {
    for (const p of [c.aManager, c.bManager]) {
      const { products } = await ok(callTool(p.accessToken, "show_stock", { limit: 50 }));
      expect(products.filter((x: any) => x.onHand < 0)).toEqual([]);
    }
  });

  it("pages through everything once", async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: Record<string, any> = await ok(callTool(c.aStaff.accessToken, "show_stock", { limit: 4, offset }));
      seen.push(...page.products.map((p: any) => p.sku));
      offset = page.nextOffset;
    }
    const all = await rowsOf(c.aManager.orgId, "SELECT 1 FROM products WHERE org_id = $1");
    expect(seen).toHaveLength(all.length);
    expect(new Set(seen).size).toBe(all.length);
  });

  it("treats % and _ in a search as plain characters", async () => {
    expect((await ok(callTool(c.aStaff.accessToken, "show_stock", { search: "%" }))).total).toBe(0);
    expect((await ok(callTool(c.aStaff.accessToken, "show_stock", { search: "_" }))).total).toBe(0);
  });
});

describe("products, suppliers and prices", () => {
  it("a used code or supplier name is refused", async () => {
    expect(textOf(await callTool(c.aManager.accessToken, "add_product", { sku: "oil-1l", name: "x", unit: "x", reorder_point: 1, reorder_quantity: 1 }))).toContain("already used");
    expect(textOf(await callTool(c.aManager.accessToken, "add_supplier", { name: "karachi MILLS", email: "a@b.example", lead_time_days: 1 }))).toContain("already a supplier");
  });

  it("a new price changes later orders, never one already made", async () => {
    const order = async () => (await ok(callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Clifton Wholesale", items: [{ sku: "SOAP-BAR", quantity: 10 }] }))).order;
    const first = await order();
    await ok(callApproved(c.aManager, "set_supplier_price", { supplier: "Clifton Wholesale", sku: "SOAP-BAR", unit_cost: 99.5 }));
    expect((await order()).total).toBe(995);
    expect(first.total).toBe(850);
    expect((await ok(callTool(c.aStaff.accessToken, "get_purchase_order", { order_number: first.orderNumber }))).order.total).toBe(850);
  });
});

describe("show_inventory_dashboard", () => {
  // B is untouched here, so its numbers can be worked out from the sample file.
  it("matches figures worked out separately, row by row", async () => {
    const org = c.bManager.orgId;
    const moves = await rowsOf<{ sku: string; quantity: number; reason: string; days: number }>(org, "SELECT sku, quantity, reason, extract(epoch FROM now() - at)::float8 / 86400 AS days FROM stock_movements JOIN products USING (org_id, product_id) WHERE org_id = $1");
    const products = await rowsOf<{ sku: string; reorder_point: number }>(org, "SELECT sku, reorder_point FROM products WHERE org_id = $1");
    const prices = await rowsOf<{ sku: string; cost: string }>(org, "SELECT sku, unit_cost AS cost FROM supplier_prices JOIN products USING (org_id, product_id) WHERE org_id = $1");
    const level = (sku: string) => moves.filter((m) => m.sku === sku).reduce((n, m) => n + m.quantity, 0);

    const { panels } = await ok(callTool(c.bManager.accessToken, "show_inventory_dashboard", { panels: ["top_sellers", "key_figures", "stock_movement"] }));
    expect(panels.map((p: any) => p.panel)).toEqual(["top_sellers", "key_figures", "stock_movement"]); // in the order asked for
    expect(panels[1].figures).toMatchObject({
      products: products.length,
      out: products.filter((p) => level(p.sku) <= 0).length,
      low: products.filter((p) => level(p.sku) > 0 && level(p.sku) <= p.reorder_point).length,
      stockValue: products.reduce((sum, p) => sum + level(p.sku) * Number(prices.find((x) => x.sku === p.sku)!.cost), 0),
      waitingApproval: 1, onTheWay: 0, overdue: 0,
    });
    const sold = (sku: string) => -moves.filter((m) => m.sku === sku && m.reason === "sold" && m.days <= 30).reduce((n, m) => n + m.quantity, 0);
    expect(panels[0].products.map((p: any) => [p.sku, p.sold])).toEqual(products.map((p) => [p.sku, sold(p.sku)] as const).sort((a, b) => b[1] - a[1]));
    expect(panels[2].weeks).toHaveLength(8);
  });

  it("shows what a company without anything has: zeros, not an error", async () => {
    const { connectNewUser } = await import("./oauth");
    const empty = await connectNewUser("empty.stock@example.test");
    const { panels } = await ok(callTool(empty.accessToken, "show_inventory_dashboard", { panels: ["key_figures", "low_stock", "open_orders", "top_sellers"] }));
    expect(panels[0].figures).toMatchObject({ products: 0, stockValue: 0, onTheWayValue: 0 });
    expect((await ok(callTool(empty.accessToken, "open_reorder_form", {}))).suppliers).toEqual([]);
  });
});
