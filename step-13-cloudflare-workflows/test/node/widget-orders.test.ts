// The orders table's checks on what arrives (widgets/shared/orders.ts), in Node.
import { describe, expect, it } from "vitest";
import { nextPageArguments, parseOrdersPage, textOf } from "../../widgets/shared/orders.ts";

const order = { order_number: "SO-1001", order_date: "2026-03-01", customer: "Ayesha Khan", city: "Lahore", lines: 2, units: 5, total: 12500 };

describe("parseOrdersPage", () => {
  it("accepts a list_orders result, with and without a next page", () => {
    expect(parseOrdersPage({ orders: [order] })).toEqual({ orders: [order] });
    expect(parseOrdersPage({ orders: [order], nextCursor: "abc" })).toEqual({ orders: [order], nextCursor: "abc" });
    expect(parseOrdersPage({ orders: [] })).toEqual({ orders: [] });
  });

  it("drops fields the table doesn't show", () => {
    expect(parseOrdersPage({ orders: [{ ...order, secret: "x" }] })).toEqual({ orders: [order] });
  });

  it("refuses anything that isn't an orders page, rather than drawing blanks", () => {
    expect(parseOrdersPage(undefined)).toBeNull();
    expect(parseOrdersPage({ groups: [] })).toBeNull();
    expect(parseOrdersPage({ orders: [{ ...order, total: "12500" }] })).toBeNull();
    expect(parseOrdersPage({ orders: [{ ...order, customer: undefined }] })).toBeNull();
  });
});

describe("nextPageArguments", () => {
  it("keeps the model's filters and adds the cursor", () => {
    expect(nextPageArguments({ from: "2026-01-01", customer: "Ayesha", limit: 10 }, "c1")).toEqual({
      from: "2026-01-01",
      customer: "Ayesha",
      limit: 10,
      cursor: "c1",
    });
  });

  it("copies only list_orders' own filters, never other input (such as an org id)", () => {
    expect(nextPageArguments({ org_id: "other-company", product: "oil", cursor: "old" }, "c2")).toEqual({ product: "oil", cursor: "c2" });
    expect(nextPageArguments(null, "c3")).toEqual({ cursor: "c3" });
  });
});

describe("textOf", () => {
  it("reads the server's message from a tool result", () => {
    expect(textOf({ content: [{ type: "text", text: "Bad dates." }] })).toBe("Bad dates.");
    expect(textOf({})).toBe("");
  });
});
