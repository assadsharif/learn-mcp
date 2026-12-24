// The widgets' own rules, and the built files the server hands out.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { orderTotal } from "../../widgets/shared/format.ts";
import { chosenLines, problemsWith, suggestedQuantities } from "../../widgets/shared/reorder.ts";

const item = (sku: string, suggested: number) => ({ sku, name: sku, unit: "bag", unitCost: 0.1, onHand: 1, onOrder: 0, reorderPoint: 5, suggested });
const supplier = { name: "Mills", leadTimeDays: 3, items: [item("A", 3), item("B", 0)] };

describe("the reorder form's rules", () => {
  it("fills in only what is suggested", () => {
    expect(suggestedQuantities([supplier])).toEqual({ Mills: { A: "3" } });
    expect(chosenLines(supplier, suggestedQuantities([supplier])).map((l) => [l.sku, l.quantity])).toEqual([["A", 3]]);
  });

  it("adds up in cents", () => {
    expect(orderTotal([{ quantity: 3, unitCost: 0.1 }, { quantity: 1, unitCost: 0.7 }])).toBe(1);
  });

  it("says what is wrong, and never drops a line it doesn't understand", () => {
    const lines = (a: string) => chosenLines(supplier, { Mills: { A: a } });
    expect(problemsWith(lines("0"))).toEqual(["Give at least one product a quantity."]);
    for (const bad of ["1.5", "-2", "abc", "100001"]) expect(problemsWith(lines(bad)), bad).toHaveLength(1);
    expect(problemsWith(lines("2"))).toEqual([]);
  });
});

describe("the built widgets", () => {
  const files = readdirSync("dist/widgets");

  it("are the four screens", () => {
    expect(files.sort()).toEqual(["dashboard.html", "order-card.html", "reorder-form.html", "stock-table.html"]);
  });

  it.each(files)("%s loads nothing from outside and carries no SQL", (file) => {
    const html = readFileSync(`dist/widgets/${file}`, "utf8");
    expect(html).not.toMatch(/<(script|link)\b[^>]*\b(src|href)\s*=/i);
    expect(html).not.toMatch(/FROM (products|purchase_orders|stock_movements)/);
  });
});
