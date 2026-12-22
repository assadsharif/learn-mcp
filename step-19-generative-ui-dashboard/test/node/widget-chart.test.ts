// The sales chart's maths (widgets/shared/chart.ts), in Node.
import { describe, expect, it } from "vitest";
import { barShare, parseSalesSummary, showingNote } from "../../widgets/shared/chart.ts";

const totals = { orders: 10, revenue: 600 };

describe("parseSalesSummary", () => {
  it("puts months oldest first, whatever order they arrive in", () => {
    const data = parseSalesSummary({
      by: "month",
      groups: [
        { month: "2026-03", orders: 2, revenue: 300 },
        { month: "2026-01", orders: 1, revenue: 100 },
        { month: "2026-02", orders: 7, revenue: 200 },
      ],
      totalGroups: 3,
      totals,
    });
    expect(data?.bars.map((b) => b.label)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(data?.bars[0]?.detail).toBe("1 order");
  });

  it("puts products and customers largest first", () => {
    const products = parseSalesSummary({
      by: "product",
      groups: [
        { product: "Rice 5kg", category: "Grains", units: 4, revenue: 100 },
        { product: "Cooking Oil 1L", category: "Oil", units: 9, revenue: 500 },
      ],
      totalGroups: 2,
      totals,
    });
    expect(products?.bars.map((b) => b.label)).toEqual(["Cooking Oil 1L", "Rice 5kg"]);
    expect(products?.bars[0]?.detail).toBe("9 units");
    const customers = parseSalesSummary({
      by: "customer",
      groups: [
        { customer: "B", city: "Lahore", orders: 1, revenue: 50 },
        { customer: "A", city: "Karachi", orders: 3, revenue: 550 },
      ],
      totalGroups: 2,
      totals,
    });
    expect(customers?.bars.map((b) => `${b.label} ${b.detail}`)).toEqual(["A Karachi", "B Lahore"]);
  });

  it("refuses anything that isn't a sales summary", () => {
    expect(parseSalesSummary(null)).toBeNull();
    expect(parseSalesSummary({ orders: [] })).toBeNull();
    expect(parseSalesSummary({ by: "week", groups: [], totalGroups: 0, totals })).toBeNull();
    expect(parseSalesSummary({ by: "month", groups: [{ month: "2026-01", revenue: "100" }], totalGroups: 1, totals })).toBeNull();
  });

  it("keeps a name with HTML in it as plain text (React draws it as characters)", () => {
    const evil = '<img src=x onerror="alert(1)">';
    const data = parseSalesSummary({ by: "customer", groups: [{ customer: evil, city: "X", orders: 1, revenue: 5 }], totalGroups: 1, totals });
    expect(data?.bars[0]?.label).toBe(evil);
  });
});

describe("barShare", () => {
  const bars = [
    { label: "a", detail: "", revenue: 200 },
    { label: "b", detail: "", revenue: 50 },
  ];
  it("scales against the largest bar", () => {
    expect(barShare(200, bars)).toBe(1);
    expect(barShare(50, bars)).toBe(0.25);
  });
  it("draws nothing for zero or negative totals, and never divides by zero", () => {
    expect(barShare(-10, bars)).toBe(0);
    expect(barShare(0, [{ label: "z", detail: "", revenue: 0 }])).toBe(0);
  });
});

describe("showingNote", () => {
  it("says when only some groups are shown", () => {
    const data = parseSalesSummary({ by: "product", groups: [{ product: "P", units: 1, revenue: 1 }], totalGroups: 30, totals })!;
    expect(showingNote(data)).toBe("Showing 1 of 30 products");
    expect(showingNote({ ...data, totalGroups: 1 })).toBe("");
  });
});
