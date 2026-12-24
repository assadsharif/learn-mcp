// The reorder form's rules, kept out of React so they are easy to test
// (test/node/widgets.test.ts). The server checks everything again.
import { MAX_QUANTITY } from "../../src/inventory.ts";
import { MAX_PO_LINES, type ReorderChoices } from "../../src/purchase-orders.ts";

export { MAX_QUANTITY };
export const MAX_LINES = MAX_PO_LINES;
type Supplier = ReorderChoices["suppliers"][number];
/** What the user typed, by supplier and then by product code. */
export type Quantities = Record<string, Record<string, string>>;

export const suggestedQuantities = (suppliers: Supplier[]): Quantities =>
  Object.fromEntries(suppliers.map((s) => [s.name, Object.fromEntries(s.items.filter((i) => i.suggested > 0).map((i) => [i.sku, String(i.suggested)]))]));

// Lines with a quantity. Something typed that isn't a whole number stays in as
// NaN, so problemsWith can say so instead of the line quietly disappearing.
export const chosenLines = (supplier: Supplier, quantities: Quantities) =>
  supplier.items
    .map((i) => ({ ...i, quantity: Number(quantities[supplier.name]?.[i.sku] || 0) }))
    .filter((l) => l.quantity !== 0);

export function problemsWith(lines: { name: string; quantity: number }[]): string[] {
  if (lines.length === 0) return ["Give at least one product a quantity."];
  const wrong = lines.filter((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QUANTITY);
  return [
    ...(lines.length > MAX_LINES ? [`An order can have ${MAX_LINES} products; this one has ${lines.length}. Send two orders.`] : []),
    ...wrong.map((l) => `${l.name}: give a whole number from 1 to ${MAX_QUANTITY.toLocaleString("en")}.`),
  ];
}

// Not crypto.randomUUID(): a host that shows widgets from a plain http page
// doesn't offer it there.
export const newRequestKey = () => `form-${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
