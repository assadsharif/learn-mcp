// The dates behind "last quarter" and friends (src/dashboard-period.ts).
import { describe, expect, it } from "vitest";
import { customRange, monthsBetween, quarterStart, resolvePeriod } from "../../src/dashboard-period.ts";

const TODAY = "2026-12-22";
const dates = (period: Parameters<typeof resolvePeriod>[0], today = TODAY, fiscal = 1) => {
  const { from, to, previous } = resolvePeriod(period, today, fiscal);
  return [from, to, previous.from, previous.to];
};

describe("resolvePeriod", () => {
  it("covers finished periods whole, against the whole period before", () => {
    expect(dates("last_month")).toEqual(["2026-11-01", "2026-11-30", "2026-10-01", "2026-10-31"]);
    expect(dates("last_quarter")).toEqual(["2026-07-01", "2026-09-30", "2026-04-01", "2026-06-30"]);
    expect(dates("last_year")).toEqual(["2025-01-01", "2025-12-31", "2024-01-01", "2024-12-31"]);
  });

  it("compares a period still running with the same number of days of the one before", () => {
    expect(dates("this_month")).toEqual(["2026-12-01", "2026-12-22", "2026-11-01", "2026-11-22"]);
    expect(dates("this_year")).toEqual(["2026-01-01", "2026-12-22", "2025-01-01", "2025-12-22"]);
    // 31 March: February has no 31st day, so it stops at the end of February.
    expect(dates("this_month", "2026-03-31")).toEqual(["2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28"]);
  });

  it("crosses the new year", () => {
    expect(dates("last_month", "2027-01-05")).toEqual(["2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"]);
    expect(dates("last_quarter", "2027-01-05")).toEqual(["2026-10-01", "2026-12-31", "2026-07-01", "2026-09-30"]);
    expect(dates("last_12_months", "2027-01-05").slice(0, 2)).toEqual(["2026-02-01", "2027-01-05"]);
  });

  it("follows the company's fiscal year for quarters", () => {
    // A year from February: quarters start in February, May, August, November.
    expect(quarterStart("2026-12-22", 2)).toBe("2026-11-01");
    expect(quarterStart("2027-01-10", 2)).toBe("2026-11-01");
    expect(dates("last_quarter", TODAY, 2).slice(0, 2)).toEqual(["2026-08-01", "2026-10-31"]);
  });
});

it("compares a chosen range with the same number of days before it", () => {
  expect(customRange("2026-09-01", "2026-09-30").previous).toEqual({ from: "2026-08-02", to: "2026-08-31" });
});

it("lists every month a range touches", () => {
  expect(monthsBetween("2026-11-15", "2027-02-01")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
});
