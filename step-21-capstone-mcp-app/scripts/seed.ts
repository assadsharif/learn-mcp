// Sample stock for a company: `karachi` and `bolan` are two different small
// distributors, so isolation can be tried with real-looking data. On purpose
// they share the product code OIL-1L and the order number PO-0001: each
// company must only ever get its own.
//
// Pure SQL, so it runs from the command line (scripts/seed-company.ts) and in
// the tests alike. It writes AS the company, in one transaction (row-level
// security refuses any other company's row), and only into a company that has
// no products yet, so a second run changes nothing.
import type { Client } from "pg";
import { inTenantTransaction } from "../src/tenant.ts";

type Product = [sku: string, name: string, unit: string, reorderPoint: number, reorderQuantity: number, opening: number, soldPerWeek: number];
type Supplier = { name: string; email: string; phone: string; leadTimeDays: number; terms: string; notes: string; prices: Record<string, number> };
type Order = { number: string; supplier: string; status: "delivered" | "ordered" | "pending_approval"; daysAgo: number; items: Record<string, number>; note?: string };
type Sample = { products: Product[]; suppliers: Supplier[]; orders: Order[] };

export type SampleName = "karachi" | "bolan";
export const SAMPLES: Record<SampleName, Sample> = {
  karachi: {
    products: [
      ["OIL-1L", "Cooking Oil 1L", "bottle", 60, 240, 400, 45],
      ["SUGAR-1KG", "Sugar 1kg", "bag", 80, 300, 640, 70],
      ["TEA-250G", "Black Tea 250g", "box", 40, 120, 250, 31],
      ["RICE-5KG", "Basmati Rice 5kg", "bag", 30, 100, 300, 20],
      ["FLOUR-10KG", "Wheat Flour 10kg", "bag", 25, 80, 215, 25],
      ["SOAP-BAR", "Bath Soap", "bar", 100, 400, 900, 60],
    ],
    suppliers: [
      { name: "Karachi Mills", email: "orders@karachimills.example", phone: "+92 21 555 0101", leadTimeDays: 3, terms: "30 days after delivery", notes: "Delivers on weekday mornings only.", prices: { "OIL-1L": 520, "SUGAR-1KG": 145, "FLOUR-10KG": 1380 } },
      { name: "Clifton Wholesale", email: "sales@cliftonwholesale.example", phone: "+92 21 555 0102", leadTimeDays: 7, terms: "Paid on delivery", notes: "", prices: { "OIL-1L": 495, "TEA-250G": 390, "RICE-5KG": 1890, "SOAP-BAR": 85 } },
    ],
    orders: [
      { number: "PO-0001", supplier: "Karachi Mills", status: "delivered", daysAgo: 30, items: { "SUGAR-1KG": 300 } },
      { number: "PO-0002", supplier: "Clifton Wholesale", status: "ordered", daysAgo: 12, items: { "TEA-250G": 120 }, note: "Needed before Ramadan." },
      { number: "PO-0003", supplier: "Karachi Mills", status: "pending_approval", daysAgo: 1, items: { "FLOUR-10KG": 80 } },
    ],
  },
  bolan: {
    products: [
      ["OIL-1L", "Bolan Mustard Oil 1L", "bottle", 20, 60, 130, 12],
      ["BLN-LENTIL", "Bolan Red Lentils 1kg", "bag", 50, 200, 500, 40],
      ["BLN-SALT", "Bolan Rock Salt 800g", "bag", 30, 150, 260, 10],
      ["BLN-DATES", "Bolan Dates 500g", "box", 25, 100, 60, 6],
    ],
    suppliers: [
      { name: "Bolan Growers", email: "desk@bolangrowers.example", phone: "+92 81 555 0201", leadTimeDays: 5, terms: "Bolan terms: 15 days", notes: "Bolan contract renews in June.", prices: { "OIL-1L": 777, "BLN-LENTIL": 310, "BLN-SALT": 64, "BLN-DATES": 420 } },
    ],
    orders: [{ number: "PO-0001", supplier: "Bolan Growers", status: "pending_approval", daysAgo: 2, items: { "BLN-DATES": 100 }, note: "Bolan festival stock" }],
  },
};

// Better Auth company IDs are short random strings. Checking the shape stops a
// stray argument from creating rows under a junk company.
const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BY = "sample-data";
const WEEKS = 8;

// Returns how many products it added: 0 when the company already had some.
export async function seedCompany(db: Client, orgId: string, name: SampleName): Promise<number> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" doesn't look like a company ID (8 to 64 letters, digits, - or _).`);
  const sample = SAMPLES[name];
  return inTenantTransaction(db, orgId, async () => {
    const has = await db.query("SELECT 1 FROM products WHERE org_id = $1 LIMIT 1", [orgId]);
    if (has.rowCount) return 0;

    const move = (sku: string, quantity: number, reason: string, daysAgo: number, orderNumber: string | null = null) =>
      db.query(
        `INSERT INTO stock_movements (org_id, product_id, quantity, reason, po_id, user_id, at)
         SELECT $1, p.product_id, $3, $4, (SELECT po_id FROM purchase_orders WHERE org_id = $1 AND po_number = $5), $6, now() - make_interval(days => $7)
           FROM products p WHERE p.org_id = $1 AND p.sku = $2`,
        [orgId, sku, quantity, reason, orderNumber, BY, daysAgo],
      );

    for (const [sku, productName, unit, reorderPoint, reorderQuantity, opening, soldPerWeek] of sample.products) {
      await db.query("INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_quantity) VALUES ($1, $2, $3, $4, $5, $6)", [orgId, sku, productName, unit, reorderPoint, reorderQuantity]);
      await move(sku, opening, "opening", WEEKS * 7 + 2);
      for (let week = 1; week <= WEEKS; week++) {
        // A little up and down, the same every time.
        await move(sku, -Math.max(1, soldPerWeek + ((week * 7 + soldPerWeek) % 5) - 2), "sold", week * 7 - 3);
        if (week === WEEKS / 2) await move(sku, -1, "damaged", week * 7 - 2);
      }
    }
    for (const s of sample.suppliers) {
      await db.query("INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, payment_terms, notes) VALUES ($1, $2, $3, $4, $5, $6, $7)", [orgId, s.name, s.email, s.phone, s.leadTimeDays, s.terms, s.notes]);
      for (const [sku, cost] of Object.entries(s.prices)) {
        await db.query(
          `INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_cost)
           SELECT $1, s.supplier_id, p.product_id, $4 FROM suppliers s JOIN products p ON p.org_id = s.org_id WHERE s.org_id = $1 AND s.name = $2 AND p.sku = $3`,
          [orgId, s.name, sku, cost],
        );
      }
    }
    for (const o of sample.orders) {
      const past = o.status === "pending_approval" ? [["created", 0]] as const : [["created", 0], ["approved", 0], ["ordered", 0], ...(o.status === "delivered" ? [["delivered", 3]] as const : [])] as const;
      await db.query(
        `INSERT INTO purchase_orders (org_id, po_number, supplier_id, status, note, created_by, created_at, due_on, run_id)
         SELECT $1, $2, supplier_id, $4, $5, $6, now() - make_interval(days => $7),
                CASE WHEN $4 <> 'pending_approval' THEN CURRENT_DATE - $7::int + lead_time_days END, gen_random_uuid()
           FROM suppliers WHERE org_id = $1 AND name = $3`,
        [orgId, o.number, o.supplier, o.status, o.note ?? "", BY, o.daysAgo],
      );
      for (const [sku, quantity] of Object.entries(o.items)) {
        await db.query(
          `INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
           SELECT $1, po.po_id, p.product_id, $4, sp.unit_cost
             FROM purchase_orders po
             JOIN products p ON p.org_id = po.org_id AND p.sku = $3
             JOIN supplier_prices sp ON (sp.org_id, sp.supplier_id, sp.product_id) = (po.org_id, po.supplier_id, p.product_id)
            WHERE po.org_id = $1 AND po.po_number = $2`,
          [orgId, o.number, sku, quantity],
        );
        if (o.status === "delivered") await move(sku, quantity, "delivered", o.daysAgo - 3, o.number);
      }
      for (const [i, [event, daysLater]] of past.entries()) {
        await db.query(
          `INSERT INTO purchase_order_events (org_id, po_id, event_no, event, user_id, at)
           SELECT $1, po_id, $3, $4, $5, now() - make_interval(days => $6) FROM purchase_orders WHERE org_id = $1 AND po_number = $2`,
          [orgId, o.number, i + 1, event, event === "ordered" ? null : BY, o.daysAgo - daysLater],
        );
      }
    }
    return sample.products.length;
  });
}
