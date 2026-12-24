// Reading a CSV file: what is accepted, and that every refusal says what to fix.
import { describe, expect, it } from "vitest";
import { ImportMessageSchema, MAX_IMPORT_ROWS, readImport, toMessages } from "../../src/csv-import.ts";

const COUNT = "sku,counted";
const tenant = { orgId: "org1", userId: "user1", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" };

describe("readImport", () => {
  it("reads quoted fields, both kinds of line ending, a byte-order mark and blank lines, and keeps file line numbers", () => {
    const rows = readImport("price_list", '\uFEFFsupplier,sku,unit_cost\r\n"Mills, ""Big""",OIL,1.50\r\n\r\nB,TEA,2\n');
    expect(rows).toEqual([
      { line: 2, fields: ['Mills, "Big"', "OIL", "1.50"] },
      { line: 4, fields: ["B", "TEA", "2"] },
    ]);
  });

  it.each([
    ["", /first line must be exactly: sku,counted/],
    ["sku;counted\nA;1", /first line must be exactly/],
    [`${COUNT}\n`, /no lines under it/],
    [`${COUNT}\nA`, /Line 2 has 1 column/],
    [`${COUNT}\nA,1,2`, /Line 2 has 3 column/],
    [`${COUNT}\n"A,1`, /never closed/],
    [`${COUNT}\nA,1\nB,2\na,3`, /Lines 2 and 4 are for the same thing/],
    [`${COUNT}\n${Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `A${i},1`).join("\n")}`, /the limit is 2000/],
  ])("refuses %#", (csv, why) => {
    expect(() => readImport("stock_count", csv)).toThrow(why);
  });
});

it("every message carries the company, and together they hold every line once", () => {
  const rows = readImport("stock_count", `${COUNT}\n${Array.from({ length: 95 }, (_, i) => `A${i},1`).join("\n")}`);
  const messages = toMessages(tenant, "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5c", "stock_count", rows);
  expect(messages.every((m) => ImportMessageSchema.safeParse(m).success && m.tenant.orgId === "org1")).toBe(true);
  expect(messages.flatMap((m) => m.rows)).toEqual(rows);
});
