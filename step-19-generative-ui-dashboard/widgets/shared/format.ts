// Small, pure formatting helpers shared by the widgets. Pure functions are
// easy to test in Node (test/node/widget-format.test.ts) without a browser.

const RUPEES = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 2 });
const COUNT = new Intl.NumberFormat("en-PK");

/** Pakistani rupees, as the server's text answers write them: "Rs 12,500". */
export function formatRupees(amount: number): string {
  return `Rs ${RUPEES.format(amount)}`;
}

/** A whole-number count with thousands separators: 1,250. */
export function formatCount(n: number): string {
  return COUNT.format(n);
}

/** "1 order" / "3 orders": the label a screen reader reads out, too. */
export function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "▲ 12% up", "▼ 5% down" or "No change". Words as well as an arrow, so it never relies on colour. */
export function changeText(change: number): string {
  const percent = Math.round(Math.abs(change) * 100);
  if (percent === 0) return "No change";
  return change > 0 ? `▲ ${percent}% up` : `▼ ${percent}% down`;
}
