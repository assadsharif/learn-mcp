// The sales chart's maths, kept out of React so it is easy to test
// (test/node/widget-chart.test.ts): read a get_sales_summary result, put the
// bars in order, and scale them.

export type SummaryBy = "month" | "product" | "customer";

export interface Bar {
  label: string; // the month (YYYY-MM), product name or customer name
  detail: string; // a second fact, e.g. "12 orders" or "Karachi"
  revenue: number;
  /** True for a month that hasn't happened yet: drawn as an outline, never as a sale. */
  estimate?: boolean;
}

export interface SalesChartData {
  by: SummaryBy;
  bars: Bar[];
  totalGroups: number;
  totals: { orders: number; revenue: number };
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isString = (v: unknown): v is string => typeof v === "string";

function toBar(by: SummaryBy, v: unknown): Bar | null {
  if (typeof v !== "object" || v === null) return null;
  const row = v as Record<string, unknown>;
  const label = row[by];
  if (!isString(label) || !isNumber(row.revenue)) return null;
  // The second fact differs by grouping (src/sales.ts SUMMARY_SQL).
  let detail = "";
  if (by === "month" && isNumber(row.orders)) detail = `${row.orders} order${row.orders === 1 ? "" : "s"}`;
  if (by === "product" && isNumber(row.units)) detail = `${row.units} unit${row.units === 1 ? "" : "s"}`;
  if (by === "customer" && isString(row.city)) detail = row.city;
  return { label, detail, revenue: row.revenue };
}

/**
 * A get_sales_summary structuredContent as chart data, or null if it isn't one.
 * Months go oldest first (a time line); products and customers largest first.
 */
export function parseSalesSummary(value: unknown): SalesChartData | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const by = v.by;
  if (by !== "month" && by !== "product" && by !== "customer") return null;
  if (!Array.isArray(v.groups) || !isNumber(v.totalGroups)) return null;
  const totals = v.totals as Record<string, unknown> | undefined;
  if (!totals || !isNumber(totals.orders) || !isNumber(totals.revenue)) return null;
  const bars = v.groups.map((g) => toBar(by, g));
  if (bars.some((b) => b === null)) return null;
  const sorted = [...(bars as Bar[])].sort((a, b) =>
    by === "month" ? a.label.localeCompare(b.label) : b.revenue - a.revenue || a.label.localeCompare(b.label),
  );
  return { by, bars: sorted, totalGroups: v.totalGroups, totals: { orders: totals.orders, revenue: totals.revenue } };
}

/**
 * Bar length as a share of the longest bar, 0 to 1. A negative or zero total
 * draws no bar (never a bar pointing the wrong way), and a chart of all
 * zeros doesn't divide by zero.
 */
export function barShare(revenue: number, bars: Bar[]): number {
  const max = Math.max(0, ...bars.map((b) => b.revenue));
  if (max <= 0 || revenue <= 0) return 0;
  return revenue / max;
}

/** "Showing 12 of 30 products", or "" when every group is shown. */
export function showingNote(data: SalesChartData): string {
  if (data.totalGroups <= data.bars.length) return "";
  const noun = data.by === "month" ? "months" : data.by === "product" ? "products" : "customers";
  return `Showing ${data.bars.length} of ${data.totalGroups} ${noun}`;
}
