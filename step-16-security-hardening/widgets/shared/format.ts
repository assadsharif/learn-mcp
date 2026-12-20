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
