// The order form's rules (widgets/shared/order-form.ts), in Node.
import { describe, expect, it } from "vitest";
import {
  type Draft,
  type FormChoices,
  createOrderArguments,
  estimateTotal,
  parseCreatedOrder,
  parseFormChoices,
  problemsWith,
} from "../../widgets/shared/order-form.ts";

const choices: FormChoices = {
  customers: [{ name: "Ayesha Traders", email: "buy@ayesha.example", city: "Karachi" }],
  products: [
    { name: "Cooking Oil 1L", list_price: 650.5 },
    { name: "Rice 5kg", list_price: 1200 },
  ],
  truncated: false,
};
const TODAY = "2026-12-12";
const good: Draft = {
  orderNumber: " SO-2101 ",
  orderDate: "",
  customerEmail: "buy@ayesha.example",
  lines: [
    { product: "Cooking Oil 1L", quantity: 3 },
    { product: "", quantity: 1 }, // an empty row the user never filled
    { product: "Rice 5kg", quantity: 1 },
  ],
};

describe("createOrderArguments", () => {
  it("builds exactly create_order's fields: no price, no company, no user", () => {
    const args = createOrderArguments(good);
    expect(args).toEqual({
      order_number: "SO-2101",
      customer_email: "buy@ayesha.example",
      items: [
        { product: "Cooking Oil 1L", quantity: 3 },
        { product: "Rice 5kg", quantity: 1 },
      ],
    });
    const text = JSON.stringify(args);
    for (const field of ["price", "unit_price", "list_price", "org", "tenant", "user"]) expect(text).not.toContain(field);
  });

  it("sends the date only when the user chose one", () => {
    expect(createOrderArguments({ ...good, orderDate: "2026-12-01" }).order_date).toBe("2026-12-01");
  });

  it("drops extra fields a line might carry", () => {
    const sneaky = { ...good, lines: [{ product: "Rice 5kg", quantity: 1, unit_price: 1 } as Draft["lines"][number]] };
    expect(createOrderArguments(sneaky).items).toEqual([{ product: "Rice 5kg", quantity: 1 }]);
  });
});

describe("problemsWith", () => {
  it("passes a good draft", () => {
    expect(problemsWith(good, choices, TODAY)).toEqual([]);
  });

  it("names every problem in words", () => {
    const bad: Draft = {
      orderNumber: "SO 21!",
      orderDate: "2027-01-01",
      customerEmail: "someone@else.example",
      lines: [
        { product: "Rice 5kg", quantity: 0 },
        { product: "rice 5kg", quantity: 2 },
      ],
    };
    const problems = problemsWith(bad, choices, TODAY);
    expect(problems).toHaveLength(5);
    expect(problems.join(" ")).toMatch(/order number.*date.*customer.*once.*quantity/is);
  });

  it("needs at least one product", () => {
    expect(problemsWith({ ...good, lines: [{ product: "", quantity: 1 }] }, choices, TODAY)).toContain("Add at least one product.");
  });
});

describe("estimateTotal", () => {
  it("adds list price x quantity, in whole paisa", () => {
    expect(estimateTotal(good.lines, choices.products)).toBe(650.5 * 3 + 1200);
  });
});

describe("parseFormChoices and parseCreatedOrder", () => {
  it("accept the tools' results and refuse other shapes", () => {
    expect(parseFormChoices(choices)).toEqual(choices);
    expect(parseFormChoices({ customers: [{ name: "x" }], products: [] })).toBeNull();
    expect(parseFormChoices(null)).toBeNull();
    const order = { order_number: "SO-1", order_date: TODAY, customer: "Ayesha Traders", city: "Karachi", lines: [], units: 4, total: 3151.5 };
    expect(parseCreatedOrder({ order })).toEqual({ order_number: "SO-1", order_date: TODAY, customer: "Ayesha Traders", units: 4, total: 3151.5 });
    expect(parseCreatedOrder({})).toBeNull();
  });

  it("keeps a customer name with HTML in it as plain text", () => {
    const evil = "<script>alert(1)</script>";
    expect(parseFormChoices({ ...choices, customers: [{ name: evil, email: "e@x.example", city: "K" }] })?.customers[0]?.name).toBe(evil);
  });
});
