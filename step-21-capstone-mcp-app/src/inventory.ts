// Products, suppliers, prices and stock movements: the SQL behind the stock
// tools. Every function takes an already-open transaction for one company
// (forTenant in src/db.ts) and still filters on org_id itself: row-level
// security is the safety net, not the only filter.
//
// The level in stock is never stored. It is the SUM of the product's movements,
// so there is no second number that could disagree with the history.
import type { Client } from "pg";
import { z } from "zod";

export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,29}$/;
export const MAX_QUANTITY = 100_000;

export const STOCK_STATUSES = ["out", "low", "ok"] as const;
export const ProductStockSchema = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  onHand: z.number().int(),
  // On approved and placed orders that haven't arrived.
  onOrder: z.number().int(),
  reorderPoint: z.number().int(),
  reorderQuantity: z.number().int(),
  status: z.enum(STOCK_STATUSES),
});
export type ProductStock = z.infer<typeof ProductStockSchema>;

// One row per product of company $1, with its level and what is on the way.
// "low" means at or below the reorder point; "out" means nothing left.
export const STOCK_CTE = `
  stock AS (
    SELECT p.product_id, p.sku, p.name, p.unit, p.reorder_point, p.reorder_quantity,
           COALESCE(m.on_hand, 0)::int AS on_hand,
           COALESCE(o.on_order, 0)::int AS on_order,
           CASE WHEN COALESCE(m.on_hand, 0) <= 0 THEN 'out'
                WHEN COALESCE(m.on_hand, 0) <= p.reorder_point THEN 'low'
                ELSE 'ok' END AS status
      FROM products p
      LEFT JOIN (SELECT product_id, sum(quantity) AS on_hand
                   FROM stock_movements WHERE org_id = $1 GROUP BY product_id) m USING (product_id)
      LEFT JOIN (SELECT l.product_id, sum(l.quantity) AS on_order
                   FROM purchase_order_lines l
                   JOIN purchase_orders po ON (po.org_id, po.po_id) = (l.org_id, l.po_id)
                  WHERE l.org_id = $1 AND po.status IN ('approved', 'ordered') GROUP BY l.product_id) o USING (product_id)
     WHERE p.org_id = $1
  )`;

type StockRow = { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number; reorder_quantity: number; status: ProductStock["status"] };
export const toProductStock = (r: StockRow): ProductStock => ({
  sku: r.sku, name: r.name, unit: r.unit, onHand: r.on_hand, onOrder: r.on_order,
  reorderPoint: r.reorder_point, reorderQuantity: r.reorder_quantity, status: r.status,
});

export const STOCK_SHOW = ["all", "low_or_out", "out"] as const;

// % and _ mean something in LIKE; the user means them literally.
export const likeText = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

export async function listStock(
  db: Client,
  orgId: string,
  q: { search?: string; show: (typeof STOCK_SHOW)[number]; limit: number; offset: number },
): Promise<{ products: ProductStock[]; total: number }> {
  const { rows } = await db.query<StockRow & { total: number }>(
    `WITH ${STOCK_CTE}
     SELECT *, count(*) OVER ()::int AS total FROM stock
      WHERE ($2::text IS NULL OR name ILIKE $2 OR sku ILIKE $2)
        AND ($3 = 'all' OR status = 'out' OR ($3 = 'low_or_out' AND status = 'low'))
      ORDER BY array_position(ARRAY['out','low','ok'], status), name, sku
      LIMIT $4 OFFSET $5`,
    [orgId, q.search ? likeText(q.search) : null, q.show, q.limit, q.offset],
  );
  return { products: rows.map(toProductStock), total: rows[0]?.total ?? 0 };
}

export const MovementSchema = z.object({
  at: z.iso.datetime(),
  quantity: z.number().int(),
  reason: z.string(),
  note: z.string(),
  orderNumber: z.string().nullable(),
});
export const PriceSchema = z.object({ supplier: z.string(), unitCost: z.number(), leadTimeDays: z.number().int() });
export type ProductDetail = { product: ProductStock; prices: z.infer<typeof PriceSchema>[]; movements: z.infer<typeof MovementSchema>[] };

export async function readProduct(db: Client, orgId: string, sku: string): Promise<ProductDetail | null> {
  const found = await db.query<StockRow & { product_id: string }>(`WITH ${STOCK_CTE} SELECT * FROM stock WHERE sku = $2`, [orgId, sku]);
  const row = found.rows[0];
  if (!row) return null;
  const prices = await db.query<{ name: string; unit_cost: number; lead_time_days: number }>(
    `SELECT s.name, sp.unit_cost::float8 AS unit_cost, s.lead_time_days
       FROM supplier_prices sp JOIN suppliers s ON (s.org_id, s.supplier_id) = (sp.org_id, sp.supplier_id)
      WHERE sp.org_id = $1 AND sp.product_id = $2 ORDER BY sp.unit_cost, s.name LIMIT 20`,
    [orgId, row.product_id],
  );
  const movements = await db.query<{ at: Date; quantity: number; reason: string; note: string; po_number: string | null }>(
    `SELECT m.at, m.quantity, m.reason, m.note, po.po_number
       FROM stock_movements m LEFT JOIN purchase_orders po ON (po.org_id, po.po_id) = (m.org_id, m.po_id)
      WHERE m.org_id = $1 AND m.product_id = $2 ORDER BY m.at DESC, m.movement_id DESC LIMIT 20`,
    [orgId, row.product_id],
  );
  return {
    product: toProductStock(row),
    prices: prices.rows.map((p) => ({ supplier: p.name, unitCost: p.unit_cost, leadTimeDays: p.lead_time_days })),
    movements: movements.rows.map((m) => ({ at: m.at.toISOString(), quantity: m.quantity, reason: m.reason, note: m.note, orderNumber: m.po_number })),
  };
}

export type NewProduct = { sku: string; name: string; unit: string; reorderPoint: number; reorderQuantity: number };

// False when the SKU is already taken.
export async function addProduct(db: Client, orgId: string, p: NewProduct): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_quantity) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (org_id, sku) DO NOTHING`,
    [orgId, p.sku, p.name, p.unit, p.reorderPoint, p.reorderQuantity],
  );
  return r.rowCount === 1;
}

export type ProductChange = Partial<Omit<NewProduct, "sku">>;
export async function updateProduct(db: Client, orgId: string, sku: string, c: ProductChange): Promise<boolean> {
  const r = await db.query(
    `UPDATE products SET name = COALESCE($3::text, name), unit = COALESCE($4::text, unit),
            reorder_point = COALESCE($5::int, reorder_point), reorder_quantity = COALESCE($6::int, reorder_quantity)
      WHERE org_id = $1 AND sku = $2`,
    [orgId, sku, c.name ?? null, c.unit ?? null, c.reorderPoint ?? null, c.reorderQuantity ?? null],
  );
  return r.rowCount === 1;
}

// --- Stock changes -------------------------------------------------------------

export const STOCK_CHANGES = ["sold", "returned", "damaged", "counted"] as const;
export type StockChange = (typeof STOCK_CHANGES)[number];

// One change to one product at a time: the lock lasts until this transaction
// ends, so two people selling the last box can't both read "1 left". Always
// lock in product_id order when there are several, so two orders can't wait
// for each other forever.
export async function lockProduct(db: Client, orgId: string, productId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`stock:${orgId}:${productId}`]);
}

export async function onHand(db: Client, orgId: string, productId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT COALESCE(sum(quantity), 0)::int AS n FROM stock_movements WHERE org_id = $1 AND product_id = $2", [orgId, productId]);
  return rows[0]!.n;
}

export type ChangeResult =
  | { ok: true; before: number; after: number; repeated: boolean }
  | { ok: false; reason: "no_product" }
  | { ok: false; reason: "not_enough"; onHand: number }
  | { ok: false; reason: "key_reused" };

// Records a sale, return, breakage or count. For "counted", `quantity` is what
// is on the shelf, and the movement is the difference. With a requestKey, the
// same request sent again changes nothing and gives the same answer.
export async function changeStock(
  db: Client,
  orgId: string,
  userId: string,
  c: { sku: string; change: StockChange; quantity: number; note?: string; requestKey?: string },
): Promise<ChangeResult> {
  const product = (await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1 AND sku = $2", [orgId, c.sku])).rows[0];
  if (!product) return { ok: false, reason: "no_product" };
  await lockProduct(db, orgId, product.product_id);
  const before = await onHand(db, orgId, product.product_id);

  if (c.requestKey) {
    const earlier = (
      await db.query<{ product_id: string; quantity: number; reason: string }>(
        "SELECT product_id, quantity, reason FROM stock_movements WHERE org_id = $1 AND request_key = $2",
        [orgId, c.requestKey],
      )
    ).rows[0];
    if (earlier) {
      const same = earlier.product_id === product.product_id && earlier.reason === c.change && (c.change === "counted" || Math.abs(earlier.quantity) === c.quantity);
      return same ? { ok: true, before, after: before, repeated: true } : { ok: false, reason: "key_reused" };
    }
  }

  const delta = c.change === "counted" ? c.quantity - before : c.change === "returned" ? c.quantity : -c.quantity;
  const after = before + delta;
  if (after < 0) return { ok: false, reason: "not_enough", onHand: before };
  // A count that matches changes nothing, so there is nothing to record.
  if (delta !== 0) {
    await db.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, user_id, request_key) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      orgId, product.product_id, delta, c.change, c.note ?? "", userId, c.requestKey ?? null,
    ]);
  }
  return { ok: true, before, after, repeated: false };
}

// --- Suppliers -------------------------------------------------------------------

export const SupplierSchema = z.object({
  name: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  leadTimeDays: z.number().int(),
  paymentTerms: z.string(),
  notes: z.string(),
  products: z.number().int(),
});
export type Supplier = z.infer<typeof SupplierSchema>;

export async function listSuppliers(db: Client, orgId: string, q: { search?: string; limit: number; offset: number }): Promise<{ suppliers: Supplier[]; total: number }> {
  const { rows } = await db.query<{ name: string; email: string; phone: string | null; lead_time_days: number; payment_terms: string; notes: string; products: number; total: number }>(
    `SELECT s.name, s.email, s.phone, s.lead_time_days, s.payment_terms, s.notes,
            (SELECT count(*)::int FROM supplier_prices sp WHERE sp.org_id = $1 AND sp.supplier_id = s.supplier_id) AS products,
            count(*) OVER ()::int AS total
       FROM suppliers s WHERE s.org_id = $1 AND ($2::text IS NULL OR s.name ILIKE $2)
      ORDER BY s.name LIMIT $3 OFFSET $4`,
    [orgId, q.search ? likeText(q.search) : null, q.limit, q.offset],
  );
  return {
    suppliers: rows.map((r) => ({ name: r.name, email: r.email, phone: r.phone, leadTimeDays: r.lead_time_days, paymentTerms: r.payment_terms, notes: r.notes, products: r.products })),
    total: rows[0]?.total ?? 0,
  };
}

export type NewSupplier = Omit<Supplier, "products">;
export async function addSupplier(db: Client, orgId: string, s: NewSupplier): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, payment_terms, notes) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, lower(name)) DO NOTHING`,
    [orgId, s.name, s.email, s.phone, s.leadTimeDays, s.paymentTerms, s.notes],
  );
  return r.rowCount === 1;
}

// The supplier's price for a product, new or changed. Orders already made keep
// the price they were made at.
export async function setPrice(db: Client, orgId: string, supplier: string, sku: string, unitCost: number): Promise<"ok" | "no_supplier" | "no_product"> {
  const s = (await db.query<{ supplier_id: string }>("SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [orgId, supplier])).rows[0];
  if (!s) return "no_supplier";
  const p = (await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1 AND sku = $2", [orgId, sku])).rows[0];
  if (!p) return "no_product";
  await db.query(
    `INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_cost) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE SET unit_cost = EXCLUDED.unit_cost`,
    [orgId, s.supplier_id, p.product_id, unitCost],
  );
  return "ok";
}
