// The failure summary of get_import_status (src/import-status.ts): small
// however many rows failed. The tool itself is in test/tenancy/import-status.test.ts.
import { describe, expect, it } from "vitest";
import { type FailedRow, MAX_FAILED_ROWS, MAX_REASONS, kindOfReason, summarizeFailures } from "../../src/import-status.ts";

const failed = (n: number, reason: (i: number) => string): FailedRow[] =>
  Array.from({ length: n }, (_, i) => ({ row: i + 2, order_number: `SO-${i}`, reason: reason(i) }));

describe("summarizeFailures", () => {
  it("stays small when 1,000 rows fail, each with different details", () => {
    const summary = summarizeFailures(failed(1000, (i) => `No customer with the email someone${i}@nowhere.test.`));
    expect(summary.by_reason).toEqual([{ reason: "No customer with that email.", rows: 1000 }]);
    expect(summary.first_rows).toHaveLength(MAX_FAILED_ROWS);
    expect(summary.more_rows).toBe(1000 - MAX_FAILED_ROWS);
    expect(JSON.stringify(summary).length).toBeLessThan(4_000);
  });

  it("caps the kinds of reason, most common first, and says how many it left out", () => {
    const summary = summarizeFailures(failed(40, (i) => (i < 20 ? "The common one." : `Reason ${i}`)));
    expect(summary.by_reason).toHaveLength(MAX_REASONS);
    expect(summary.by_reason[0]).toEqual({ reason: "The common one.", rows: 20 });
    expect(summary.more_reasons).toBe(21 - MAX_REASONS);
  });
});

describe("kindOfReason", () => {
  it.each([
    ["Order number SO-1 already exists.", "Order number ... already exists."],
    ['No product named "Say \\"hi\\" 1L".', "No product named ...."],
    ["order_date 2031-01-01 must be between 2000-01-01 and today (2026-12-15).", "order_date must be between 2000-01-01 and today (2026-12-15)."],
    ["customer_email differs from line 7 of the same order.", "customer_email differs from the first line of the same order."],
    ["Not imported, because line 3, 9 of the same order has a problem.", "Not imported, because another line of the same order has a problem."],
    ["quantity must be a whole number from 1 to 10,000.", "quantity must be a whole number from 1 to 10,000."],
  ])("%s", (reason, kind) => {
    expect(kindOfReason(reason)).toBe(kind);
  });
});
